# WinElevate-MCP TODO

> 基于 PRD 路线图，跟踪开发进度与后续规划。
> 上次更新：2026-03-03 (v2.1)

---

## 已完成

### v2.0

- [x] **文件哈希校验** — `win_admin_read` 返回 SHA-256，`win_admin_write` / `win_admin_edit` 支持 `expectedHash` 参数防竞态覆写
- [x] **操作审计日志** — 所有工具调用自动记录到 `~/.winelevate-mcp/audit.log`（JSON Lines 格式），支持 `WINELEVATE_AUDIT_LOG` 环境变量自定义路径

### v2.1

- [x] **H1 — 命令注入防御加固** — `win_fix_acl` 增加 `SHELL_UNSAFE_CHARS` 路径字符白名单校验，拦截 `"`, `|`, `` ` ``, `;`, `&`, `^` 等 shell 注入字符
- [x] **M1 — 二进制文件支持** — 新增 `encoding: "base64"` 模式，`win_admin_read` 返回 base64 编码，`win_admin_write` 接受 base64 解码写入；`win_admin_edit` 正确拒绝 base64
- [x] **M2 — 批量操作** — 新增 `win_admin_batch` 工具，单次调用处理多个读/写/编辑/ACL 操作，支持 `continue_on_error` 模式
- [x] **M3 — win_fix_acl 文件/目录区分处理** — 自动检测目标类型，文件时去掉 `/R` 参数避免 takeown 警告，目录时保留递归

---

## 待开发

### 低优先级

| # | 功能 | 说明 | 复杂度 |
|---|------|------|--------|
| L1 | **注册表操作** | 新增 `win_registry_read` / `win_registry_write` 工具，通过 `reg query` / `reg add` 提供注册表读写能力 | 中 |
| L2 | **审计日志轮转** | 当日志文件超过指定大小（如 10MB）时自动轮转，防止日志无限增长 | 低 |
| L3 | **文件信息查询** | 新增 `win_admin_stat` 工具，返回文件大小、创建/修改时间、权限、是否被锁定等元信息 | 低 |
| L4 | **进程文件锁检测** | 检测指定文件被哪个进程锁定（通过 `handle.exe` 或 PowerShell），辅助诊断 EBUSY 错误 | 高 |

---

## 决策记录

| 日期 | 决策 | 原因 |
|------|------|------|
| 2026-03 | v2.0 优先实现哈希校验 + 审计日志 | PRD 安全考量中竞态条件和操作可审计性是核心需求 |
| 2026-03 | v2.1 实现 H1 + M1~M3 | 命令注入防御、二进制支持、批量操作、ACL 文件/目录区分均已验证通过 |

---

## 备注

- PRD 文档位置：`docs/PRD_WinElevate_MCP.md`
- 所有新工具应遵循现有模式：路径归一化 → 业务逻辑 → 审计日志记录
- 新增工具需同步更新 PRD 工具清单（§2.1）和版本历史（§7）
