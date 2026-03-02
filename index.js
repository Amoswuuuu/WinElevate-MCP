import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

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

const server = new Server(
  {
    name: "winelevate-mcp",
    version: "1.1.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Define tools
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "win_admin_read",
        description: "Read a file on Windows as an administrator. Overcomes EPERM/EBUSY errors. Normalizes Git Bash paths (e.g. /c/...).",
        inputSchema: {
          type: "object",
          properties: {
            filePath: {
              type: "string",
              description: "The absolute path of the file to read."
            },
            encoding: {
              type: "string",
              description: "The encoding to use (default: utf8).",
              default: "utf8"
            }
          },
          required: ["filePath"]
        }
      },
      {
        name: "win_admin_write",
        description: "Write to a file on Windows as an administrator. Creates parent directories if they do not exist. Normalizes Git Bash paths.",
        inputSchema: {
          type: "object",
          properties: {
            filePath: {
              type: "string",
              description: "The absolute path of the file to write to."
            },
            content: {
              type: "string",
              description: "The content to write to the file."
            },
            encoding: {
              type: "string",
              description: "The encoding to use (default: utf8).",
              default: "utf8"
            }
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
            filePath: {
              type: "string",
              description: "The absolute path of the file to edit."
            },
            old_string: {
              type: "string",
              description: "The exact text to find in the file. Must not be empty."
            },
            new_string: {
              type: "string",
              description: "The replacement text."
            },
            encoding: {
              type: "string",
              description: "The encoding to use (default: utf8).",
              default: "utf8"
            },
            replace_all: {
              type: "boolean",
              description: "If true, replace all occurrences. If false (default), exactly one match is required or the operation fails.",
              default: false
            }
          },
          required: ["filePath", "old_string", "new_string"]
        }
      },
      {
        name: "win_fix_acl",
        description: "Take ownership and reset ACL permissions for a file or directory using takeown and icacls. Normalizes Git Bash paths.",
        inputSchema: {
          type: "object",
          properties: {
            targetPath: {
              type: "string",
              description: "The absolute path of the file or directory to fix."
            }
          },
          required: ["targetPath"]
        }
      }
    ]
  };
});

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    if (name === "win_admin_read") {
      const filePath = normalizePath(String(args.filePath));
      const encoding = String(args.encoding || "utf8");

      try {
        const data = fs.readFileSync(filePath, { encoding });
        return {
          content: [{ type: "text", text: data }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to read file: ${err.message}` }]
        };
      }
    }

    else if (name === "win_admin_write") {
      const filePath = normalizePath(String(args.filePath));
      const content = String(args.content);
      const encoding = String(args.encoding || "utf8");

      try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
           fs.mkdirSync(dir, { recursive: true });
        }
        fs.writeFileSync(filePath, content, { encoding });
        return {
          content: [{ type: "text", text: `Successfully wrote to ${filePath}` }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to write file: ${err.message}` }]
        };
      }
    }

    else if (name === "win_admin_edit") {
      const filePath = normalizePath(String(args.filePath));
      const old_string = String(args.old_string);
      const new_string = String(args.new_string);
      const encoding = String(args.encoding || "utf8");
      const replace_all = Boolean(args.replace_all);

      // Input validation
      if (!old_string) {
        return {
          isError: true,
          content: [{ type: "text", text: "old_string must not be empty. Provide the exact text to find and replace." }]
        };
      }
      if (old_string === new_string) {
        return {
          isError: true,
          content: [{ type: "text", text: "old_string and new_string are identical. No changes needed." }]
        };
      }

      try {
        // Read current file content
        const fileContent = fs.readFileSync(filePath, { encoding });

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
              isError: true,
              content: [{ type: "text", text: `old_string not found in ${filePath}. The file has ${lineCount} lines and uses ${fileUseCRLF ? "CRLF" : "LF"} line endings. Make sure the old_string matches the file content exactly, including whitespace and indentation. You may want to read the file first with win_admin_read to verify the current content.` }]
            };
          }
          useNormalized = true;
        }

        // Ambiguity check
        if (!replace_all && matchCount > 1) {
          return {
            isError: true,
            content: [{ type: "text", text: `Found ${matchCount} occurrences of old_string in ${filePath}, but replace_all is false. To avoid ambiguous edits, either: (1) include more surrounding context in old_string to make the match unique, or (2) set replace_all to true if all ${matchCount} occurrences should be replaced.` }]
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
        return {
          content: [{ type: "text", text: `Successfully edited ${filePath} (${matchCount} replacement${matchCount > 1 ? "s" : ""} made).` }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to edit file: ${err.message}` }]
        };
      }
    }

    else if (name === "win_fix_acl") {
      const targetPath = normalizePath(String(args.targetPath));

      try {
        let output = "";
        try {
          output += execSync(`takeown /F "${targetPath}" /R /D Y`, { encoding: 'utf8', stdio: 'pipe' }) + "\n";
        } catch (execErr) {
           output += execErr.message + "\n" + (execErr.stdout || "") + "\n" + (execErr.stderr || "") + "\n";
        }

        try {
          output += execSync(`icacls "${targetPath}" /grant administrators:F /T`, { encoding: 'utf8', stdio: 'pipe' }) + "\n";
        } catch (execErr) {
           output += execErr.message + "\n" + (execErr.stdout || "") + "\n" + (execErr.stderr || "") + "\n";
        }

        return {
          content: [{ type: "text", text: `ACL fix output for ${targetPath}:\n${output}` }]
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: "text", text: `Failed to fix ACL: ${err.message}` }]
        };
      }
    }

    else {
      throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text", text: `Unexpected error: ${error.message}` }]
    };
  }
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
