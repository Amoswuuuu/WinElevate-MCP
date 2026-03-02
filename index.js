import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execSync } from 'child_process';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

// --- Utility functions ---

// Custom path normalization for Git Bash / WSL paths
function normalizePath(targetPath) {
  if (!targetPath) return targetPath;
  let normalized = targetPath.replace(/\\/g, '/');

  // Convert /c/path or /C/path to C:/path
  const driveRegex = /^\/([a-zA-Z])\/(.*)/;
  const match = normalized.match(driveRegex);
  if (match) {
    normalized = `${match[1].toUpperCase()}:/${match[2]}`;
  }

  return path.resolve(normalized);
}

// [H1] Validate path is safe to embed in a shell command (double-quoted context in cmd.exe)
const SHELL_UNSAFE_CHARS = /["\x00`|&;<>^!%\n\r]/;
function validatePathForShell(targetPath) {
  if (SHELL_UNSAFE_CHARS.test(targetPath)) {
    const matched = targetPath.match(SHELL_UNSAFE_CHARS);
    throw new Error(
      `Path contains shell-unsafe character (code ${matched[0].charCodeAt(0)}). ` +
      `Refusing to execute to prevent command injection. ` +
      `Remove special characters from the path and try again.`
    );
  }
}

// Count non-overlapping occurrences of `search` in `text` (no regex, safe for special chars)
function countOccurrences(text, search) {
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(search, index)) !== -1) {
    count++;
    index += search.length;
  }
  return count;
}

// Replace only the first occurrence (no regex, safe for $1, $& etc.)
function replaceFirst(text, search, replacement) {
  const index = text.indexOf(search);
  if (index === -1) return text;
  return text.substring(0, index) + replacement + text.substring(index + search.length);
}

// Replace all occurrences (no regex, safe for special chars)
function replaceAllOccurrences(text, search, replacement) {
  let result = '';
  let lastIndex = 0;
  let index;
  while ((index = text.indexOf(search, lastIndex)) !== -1) {
    result += text.substring(lastIndex, index) + replacement;
    lastIndex = index + search.length;
  }
  result += text.substring(lastIndex);
  return result;
}

// Compute SHA-256 hex hash of a file's raw bytes on disk
function computeFileHash(filePath) {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// Resolve the audit log file path
function getAuditLogPath() {
  if (process.env.WINELEVATE_AUDIT_LOG) {
    return path.resolve(process.env.WINELEVATE_AUDIT_LOG);
  }
  const homeDir = process.env.USERPROFILE || process.env.HOME || 'C:\\Users\\Default';
  return path.join(homeDir, '.winelevate-mcp', 'audit.log');
}

// Write a single audit log entry (JSON Lines). Never throws.
function writeAuditLog(entry) {
  try {
    const logPath = getAuditLogPath();
    const logDir = path.dirname(logPath);
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true });
    }
    const line = JSON.stringify(entry) + '\n';
    fs.appendFileSync(logPath, line, { encoding: 'utf8' });
  } catch (err) {
    console.error(`[WinElevate-MCP] Audit log write failed: ${err.message}`);
  }
}

// --- Tool executor functions (reusable by single call and batch) ---

function execRead(args) {
  const filePath = normalizePath(String(args.filePath));
  const encoding = String(args.encoding || "utf8");
  const isBase64 = encoding.toLowerCase() === "base64";

  try {
    if (isBase64) {
      // [M1] Binary read: return base64-encoded content
      const buffer = fs.readFileSync(filePath);
      const hash = computeFileHash(filePath);
      const b64 = buffer.toString('base64');
      return {
        filePath,
        auditResult: 'success',
        auditSummary: `Read binary file (${buffer.length} bytes)`,
        response: { content: [{ type: "text", text: `${b64}\n\n[Size: ${buffer.length} bytes]\n[SHA-256: ${hash}]` }] }
      };
    }

    const data = fs.readFileSync(filePath, { encoding });
    const hash = computeFileHash(filePath);
    return {
      filePath,
      auditResult: 'success',
      auditSummary: `Read file (${Buffer.byteLength(data, encoding)} bytes)`,
      response: { content: [{ type: "text", text: `${data}\n\n[SHA-256: ${hash}]` }] }
    };
  } catch (err) {
    return {
      filePath,
      auditResult: 'error',
      auditSummary: `Read failed: ${err.message}`,
      response: { isError: true, content: [{ type: "text", text: `Failed to read file: ${err.message}` }] }
    };
  }
}

function execWrite(args) {
  const filePath = normalizePath(String(args.filePath));
  const content = String(args.content);
  const encoding = String(args.encoding || "utf8");
  const isBase64 = encoding.toLowerCase() === "base64";
  const expectedHash = args.expectedHash ? String(args.expectedHash) : null;

  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // Hash verification (only if file exists AND expectedHash is provided)
    if (expectedHash && fs.existsSync(filePath)) {
      const currentHash = computeFileHash(filePath);
      if (currentHash !== expectedHash) {
        return {
          filePath,
          auditResult: 'error',
          auditSummary: 'Hash mismatch - write aborted',
          response: { isError: true, content: [{ type: "text", text: `Hash mismatch: file ${filePath} was modified externally. Expected hash: ${expectedHash}, current hash: ${currentHash}. Re-read the file with win_admin_read to get the latest content and hash before retrying.` }] }
        };
      }
    }

    if (isBase64) {
      // [M1] Binary write: decode base64 content to buffer
      const buffer = Buffer.from(content, 'base64');
      fs.writeFileSync(filePath, buffer);
      const newHash = computeFileHash(filePath);
      return {
        filePath,
        auditResult: 'success',
        auditSummary: `Wrote binary file (${buffer.length} bytes)`,
        response: { content: [{ type: "text", text: `Successfully wrote binary to ${filePath} (${buffer.length} bytes)\n\n[SHA-256: ${newHash}]` }] }
      };
    }

    fs.writeFileSync(filePath, content, { encoding });
    const newHash = computeFileHash(filePath);
    return {
      filePath,
      auditResult: 'success',
      auditSummary: `Wrote file (${content.length} chars)`,
      response: { content: [{ type: "text", text: `Successfully wrote to ${filePath}\n\n[SHA-256: ${newHash}]` }] }
    };
  } catch (err) {
    return {
      filePath,
      auditResult: 'error',
      auditSummary: `Write failed: ${err.message}`,
      response: { isError: true, content: [{ type: "text", text: `Failed to write file: ${err.message}` }] }
    };
  }
}

function execEdit(args) {
  const filePath = normalizePath(String(args.filePath));
  const old_string = String(args.old_string);
  const new_string = String(args.new_string);
  const encoding = String(args.encoding || "utf8");
  const replace_all = Boolean(args.replace_all);
  const expectedHash = args.expectedHash ? String(args.expectedHash) : null;

  // [M1] Reject base64 for edit — text replacement is meaningless for binary
  if (encoding.toLowerCase() === "base64") {
    return {
      filePath,
      auditResult: 'error',
      auditSummary: 'Edit failed: base64 not supported',
      response: { isError: true, content: [{ type: "text", text: "win_admin_edit does not support base64 encoding. Use win_admin_read + win_admin_write for binary files." }] }
    };
  }

  // Input validation
  if (!old_string) {
    return {
      filePath,
      auditResult: 'error',
      auditSummary: 'Edit failed: empty old_string',
      response: { isError: true, content: [{ type: "text", text: "old_string must not be empty. Provide the exact text to find and replace." }] }
    };
  }
  if (old_string === new_string) {
    return {
      filePath,
      auditResult: 'error',
      auditSummary: 'Edit failed: old_string identical to new_string',
      response: { isError: true, content: [{ type: "text", text: "old_string and new_string are identical. No changes needed." }] }
    };
  }

  try {
    // Read current file content
    const fileContent = fs.readFileSync(filePath, { encoding });

    // Hash verification
    if (expectedHash) {
      const currentHash = computeFileHash(filePath);
      if (currentHash !== expectedHash) {
        return {
          filePath,
          auditResult: 'error',
          auditSummary: 'Hash mismatch - edit aborted',
          response: { isError: true, content: [{ type: "text", text: `Hash mismatch: file ${filePath} was modified externally. Expected hash: ${expectedHash}, current hash: ${currentHash}. Re-read the file with win_admin_read to get the latest content and hash before retrying.` }] }
        };
      }
    }

    // Detect line endings
    const crlfCount = (fileContent.match(/\r\n/g) || []).length;
    const lfCount = (fileContent.match(/(?<!\r)\n/g) || []).length;
    const fileUseCRLF = crlfCount > lfCount;

    // Pass 1: Try exact match
    let matchCount = countOccurrences(fileContent, old_string);
    let useNormalized = false;

    if (matchCount === 0) {
      // Pass 2: CRLF-insensitive matching
      const fileNorm = fileContent.replace(/\r\n/g, "\n");
      const oldNorm = old_string.replace(/\r\n/g, "\n");
      matchCount = countOccurrences(fileNorm, oldNorm);

      if (matchCount === 0) {
        const lineCount = fileContent.split("\n").length;
        return {
          filePath,
          auditResult: 'error',
          auditSummary: 'Edit failed: old_string not found',
          response: { isError: true, content: [{ type: "text", text: `old_string not found in ${filePath}. The file has ${lineCount} lines and uses ${fileUseCRLF ? "CRLF" : "LF"} line endings. Make sure the old_string matches the file content exactly, including whitespace and indentation. You may want to read the file first with win_admin_read to verify the current content.` }] }
        };
      }
      useNormalized = true;
    }

    // Ambiguity check
    if (!replace_all && matchCount > 1) {
      return {
        filePath,
        auditResult: 'error',
        auditSummary: `Edit failed: ${matchCount} ambiguous matches`,
        response: { isError: true, content: [{ type: "text", text: `Found ${matchCount} occurrences of old_string in ${filePath}, but replace_all is false. To avoid ambiguous edits, either: (1) include more surrounding context in old_string to make the match unique, or (2) set replace_all to true if all ${matchCount} occurrences should be replaced.` }] }
      };
    }

    // Perform replacement
    let result;
    if (useNormalized) {
      const fileNorm = fileContent.replace(/\r\n/g, "\n");
      const oldNorm = old_string.replace(/\r\n/g, "\n");
      const newNorm = new_string.replace(/\r\n/g, "\n");
      const replaced = replace_all
        ? replaceAllOccurrences(fileNorm, oldNorm, newNorm)
        : replaceFirst(fileNorm, oldNorm, newNorm);
      result = fileUseCRLF ? replaced.replace(/\n/g, "\r\n") : replaced;
    } else {
      result = replace_all
        ? replaceAllOccurrences(fileContent, old_string, new_string)
        : replaceFirst(fileContent, old_string, new_string);
    }

    // Write result back
    fs.writeFileSync(filePath, result, { encoding });
    const newHash = computeFileHash(filePath);
    return {
      filePath,
      auditResult: 'success',
      auditSummary: `Edited file (${matchCount} replacement${matchCount > 1 ? "s" : ""})`,
      response: { content: [{ type: "text", text: `Successfully edited ${filePath} (${matchCount} replacement${matchCount > 1 ? "s" : ""} made).\n\n[SHA-256: ${newHash}]` }] }
    };
  } catch (err) {
    return {
      filePath,
      auditResult: 'error',
      auditSummary: `Edit failed: ${err.message}`,
      response: { isError: true, content: [{ type: "text", text: `Failed to edit file: ${err.message}` }] }
    };
  }
}

function execFixAcl(args) {
  const targetPath = normalizePath(String(args.targetPath));

  // [H1] Validate path for shell safety before passing to execSync
  try {
    validatePathForShell(targetPath);
  } catch (err) {
    return {
      filePath: targetPath,
      auditResult: 'error',
      auditSummary: `ACL fix blocked: ${err.message}`,
      response: { isError: true, content: [{ type: "text", text: err.message }] }
    };
  }

  try {
    // [M3] Detect file vs directory to adjust command flags
    let isDirectory = false;
    try {
      const stat = fs.statSync(targetPath);
      isDirectory = stat.isDirectory();
    } catch {
      // If stat fails (target inaccessible), default to directory mode (safer, more permissive)
      isDirectory = true;
    }

    let output = "";

    // takeown: use /R (recursive) only for directories
    const takeownCmd = isDirectory
      ? `takeown /F "${targetPath}" /R /D Y`
      : `takeown /F "${targetPath}"`;
    try {
      output += execSync(takeownCmd, { encoding: 'utf8', stdio: 'pipe' }) + "\n";
    } catch (execErr) {
      output += execErr.message + "\n" + (execErr.stdout || "") + "\n" + (execErr.stderr || "") + "\n";
    }

    // icacls: use /T (recursive) only for directories
    const icaclsCmd = isDirectory
      ? `icacls "${targetPath}" /grant administrators:F /T`
      : `icacls "${targetPath}" /grant administrators:F`;
    try {
      output += execSync(icaclsCmd, { encoding: 'utf8', stdio: 'pipe' }) + "\n";
    } catch (execErr) {
      output += execErr.message + "\n" + (execErr.stdout || "") + "\n" + (execErr.stderr || "") + "\n";
    }

    return {
      filePath: targetPath,
      auditResult: 'success',
      auditSummary: `ACL fix completed (${isDirectory ? "directory" : "file"} mode)`,
      response: { content: [{ type: "text", text: `ACL fix output for ${targetPath} (${isDirectory ? "directory" : "file"} mode):\n${output}` }] }
    };
  } catch (err) {
    return {
      filePath: targetPath,
      auditResult: 'error',
      auditSummary: `ACL fix failed: ${err.message}`,
      response: { isError: true, content: [{ type: "text", text: `Failed to fix ACL: ${err.message}` }] }
    };
  }
}

// Tool executor dispatch map (used by single call and batch)
const TOOL_EXECUTORS = {
  win_admin_read: execRead,
  win_admin_write: execWrite,
  win_admin_edit: execEdit,
  win_fix_acl: execFixAcl,
};

// --- Server setup ---

const server = new Server(
  { name: "winelevate-mcp", version: "2.1.0" },
  { capabilities: { tools: {} } }
);

// Define tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "win_admin_read",
        description: "Read a file on Windows as an administrator. Overcomes EPERM/EBUSY errors. Normalizes Git Bash paths (e.g. /c/...). Supports base64 encoding for binary files.",
        inputSchema: {
          type: "object",
          properties: {
            filePath: { type: "string", description: "The absolute path of the file to read." },
            encoding: { type: "string", description: "The encoding to use (default: utf8). Set to \"base64\" to read binary files as base64-encoded string.", default: "utf8" }
          },
          required: ["filePath"]
        }
      },
      {
        name: "win_admin_write",
        description: "Write to a file on Windows as an administrator. Creates parent directories if they do not exist. Normalizes Git Bash paths. Supports base64 encoding for binary files.",
        inputSchema: {
          type: "object",
          properties: {
            filePath: { type: "string", description: "The absolute path of the file to write to." },
            content: { type: "string", description: "The content to write to the file. If encoding is \"base64\", this should be a base64-encoded string." },
            encoding: { type: "string", description: "The encoding to use (default: utf8). Set to \"base64\" to decode the content from base64 before writing.", default: "utf8" },
            expectedHash: { type: "string", description: "Optional SHA-256 hash of the file's current content. If provided, the write will be aborted if the file's current hash does not match (prevents overwriting externally modified files). Obtain this hash from a prior win_admin_read call." }
          },
          required: ["filePath", "content"]
        }
      },
      {
        name: "win_admin_edit",
        description: "Apply a surgical text replacement in a file on Windows as an administrator. Finds old_string and replaces it with new_string without rewriting the entire file content. Normalizes Git Bash paths. Handles CRLF/LF mismatches transparently.",
        inputSchema: {
          type: "object",
          properties: {
            filePath: { type: "string", description: "The absolute path of the file to edit." },
            old_string: { type: "string", description: "The exact text to find in the file. Must not be empty." },
            new_string: { type: "string", description: "The replacement text." },
            encoding: { type: "string", description: "The encoding to use (default: utf8).", default: "utf8" },
            replace_all: { type: "boolean", description: "If true, replace all occurrences. If false (default), exactly one match is required or the operation fails.", default: false },
            expectedHash: { type: "string", description: "Optional SHA-256 hash of the file's current content. If provided, the edit will be aborted if the file's current hash does not match (prevents editing externally modified files). Obtain this hash from a prior win_admin_read call." }
          },
          required: ["filePath", "old_string", "new_string"]
        }
      },
      {
        name: "win_fix_acl",
        description: "Take ownership and reset ACL permissions for a file or directory using takeown and icacls. Normalizes Git Bash paths. Automatically detects file vs directory and adjusts command flags accordingly.",
        inputSchema: {
          type: "object",
          properties: {
            targetPath: { type: "string", description: "The absolute path of the file or directory to fix." }
          },
          required: ["targetPath"]
        }
      },
      {
        name: "win_admin_batch",
        description: "Execute multiple file operations in a single call. Reduces MCP round-trips for bulk tasks. Each operation is executed sequentially and audited independently. Stops on first error unless continue_on_error is true.",
        inputSchema: {
          type: "object",
          properties: {
            operations: {
              type: "array",
              description: "Array of operations to execute sequentially.",
              items: {
                type: "object",
                properties: {
                  tool: {
                    type: "string",
                    enum: ["win_admin_read", "win_admin_write", "win_admin_edit", "win_fix_acl"],
                    description: "The tool to execute."
                  },
                  args: {
                    type: "object",
                    description: "Arguments for the tool (same schema as calling the tool directly)."
                  }
                },
                required: ["tool", "args"]
              }
            },
            continue_on_error: {
              type: "boolean",
              description: "If true, continue executing remaining operations after an error. If false (default), stop at first error.",
              default: false
            }
          },
          required: ["operations"]
        }
      }
    ]
  };
});

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  const startTime = Date.now();

  // --- [M2] Batch operation handler ---
  if (name === "win_admin_batch") {
    const operations = args.operations;
    const continueOnError = Boolean(args.continue_on_error);

    if (!Array.isArray(operations) || operations.length === 0) {
      writeAuditLog({
        timestamp: new Date().toISOString(),
        tool: 'win_admin_batch',
        filePath: '(batch)',
        result: 'error',
        summary: 'Empty or invalid operations array',
        durationMs: Date.now() - startTime
      });
      return {
        isError: true,
        content: [{ type: "text", text: "operations must be a non-empty array." }]
      };
    }

    const results = [];
    let errorCount = 0;
    let stopped = false;

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i];
      const opStartTime = Date.now();
      const executor = TOOL_EXECUTORS[op.tool];

      if (!executor) {
        const errMsg = `Unknown tool "${op.tool}"`;
        results.push(`[${i + 1}/${operations.length}] ERROR: ${errMsg}`);
        errorCount++;
        writeAuditLog({
          timestamp: new Date().toISOString(),
          tool: op.tool || '(null)',
          filePath: '(unknown)',
          result: 'error',
          summary: `(batch ${i + 1}/${operations.length}) ${errMsg}`,
          durationMs: Date.now() - opStartTime
        });
        if (!continueOnError) { stopped = true; break; }
        continue;
      }

      const result = executor(op.args || {});
      const responseText = result.response.content[0].text;
      const prefix = result.response.isError ? 'ERROR' : 'OK';
      results.push(`[${i + 1}/${operations.length}] ${prefix}: ${responseText}`);
      if (result.response.isError) errorCount++;

      writeAuditLog({
        timestamp: new Date().toISOString(),
        tool: op.tool,
        filePath: result.filePath || '(unknown)',
        result: result.auditResult,
        summary: `(batch ${i + 1}/${operations.length}) ${result.auditSummary}`,
        durationMs: Date.now() - opStartTime
      });

      if (result.response.isError && !continueOnError) { stopped = true; break; }
    }

    const executed = results.length;
    const succeeded = executed - errorCount;
    let summary = `Batch: ${executed}/${operations.length} executed, ${succeeded} succeeded, ${errorCount} failed.`;
    if (stopped) summary += ` Stopped at operation ${executed} due to error.`;

    writeAuditLog({
      timestamp: new Date().toISOString(),
      tool: 'win_admin_batch',
      filePath: '(batch)',
      result: errorCount > 0 ? 'partial' : 'success',
      summary,
      durationMs: Date.now() - startTime
    });

    return {
      content: [{ type: "text", text: `${summary}\n\n${results.join('\n\n')}` }]
    };
  }

  // --- Single tool execution ---
  const executor = TOOL_EXECUTORS[name];
  if (!executor) {
    writeAuditLog({
      timestamp: new Date().toISOString(),
      tool: name,
      filePath: '(unknown)',
      result: 'error',
      summary: `Unknown tool: ${name}`,
      durationMs: Date.now() - startTime
    });
    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }]
    };
  }

  const result = executor(args);
  writeAuditLog({
    timestamp: new Date().toISOString(),
    tool: name,
    filePath: result.filePath || '(unknown)',
    result: result.auditResult,
    summary: result.auditSummary,
    durationMs: Date.now() - startTime
  });

  return result.response;
});

async function run() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("WinElevate-MCP server is running on stdio");
}

run().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
