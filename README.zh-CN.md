<div align="center">

# 🛡️ WinElevate-MCP

**打破 Windows 权限墙，让你的 AI 编程助手畅通无阻。**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D18-green?logo=node.js)](https://nodejs.org/)
[![MCP](https://img.shields.io/badge/MCP-Compatible-blue?logo=data:image/svg+xml;base64,PHN2Zy8+)](https://modelcontextprotocol.io/)
[![Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6?logo=windows)](https://www.microsoft.com/windows)

[English](README.md) | [简体中文](README.zh-CN.md)

</div>

---

## 😤 痛点

你的 AI 编程助手是不是经常撞上这样的墙？

```
Error: EPERM: operation not permitted, open 'C:\Windows\System32\drivers\etc\hosts'
```

```
Error: EBUSY: resource busy or locked, open 'C:\ProgramData\config.dat'
```

当 AI Agent（如 **Claude Code**）在 Windows 上工作时，三大问题不断打断工作流：

| 💥 痛点 | 症状 |
|---|---|
| 🔒 **EPERM / UAC 权限墙** | 无法碰系统文件、受保护目录、注册表关联配置 |
| 🔐 **EBUSY 文件占用锁** | Windows 强制文件锁定，被其他进程占用的文件无法访问 |
| 🔀 **路径转义黑洞** | Git Bash 路径 (`/c/Windows/...`) ≠ Windows 路径 (`C:\Windows\...`) |

**结果？** AI 停下来，让你手动操作，自主编程的魔法瞬间消失。😩

---

## ✨ 解决方案

**WinElevate-MCP** 是一个轻量级 [MCP](https://modelcontextprotocol.io/) 服务器，给你的 AI Agent 一把打开 Windows 的万能钥匙 🔑 —— 通过 stdio 提供管理员级文件系统访问，并自动处理路径转换。

### 🧰 三把利器，零摩擦

| 工具 | 功能 |
|---|---|
| 📖 `win_admin_read` | 以管理员权限读取任何文件 —— 包括被锁定的系统文件 |
| ✏️ `win_admin_write` | 以管理员权限写入文件 —— 自动创建多层父目录 |
| 🛠️ `win_fix_acl` | 通过 `takeown` + `icacls` 夺取所有权并重置 ACL 权限 |

### 🔄 自动路径转换

告别路径烦恼。所有工具自动转换 Git Bash / WSL 路径：

```
/c/Windows/System32  →  C:\Windows\System32  ✅
/d/Users/test        →  D:\Users\test        ✅
C:\Users\test        →  C:\Users\test        ✅ (保持不变)
```

---

## 🚀 快速开始

### 前置条件

- 🪟 **Windows 10 / 11**
- 💚 **Node.js** >= 18
- 👑 **管理员终端**（以获得完整功能）

### 安装

```bash
git clone https://github.com/user/WinElevate-MCP.git
cd WinElevate-MCP
npm install
```

### 挂载到 Claude Code

打开**管理员终端**，启动 Claude Code，然后执行：

```
/mcp add winelevate node "C:\你的路径\WinElevate-MCP\index.js"
```

搞定！🎉 三个工具现在已经可以被 AI Agent 调用了。

### 独立运行

```bash
node index.js
```

服务器通过 stdio 通信，等待 stdin 上的 MCP JSON-RPC 请求。

---

## 📖 工具详解

### 📖 `win_admin_read`

以管理员权限读取文件，突破 EPERM/EBUSY 错误。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `filePath` | string | ✅ | 文件的绝对路径 |
| `encoding` | string | ❌ | 文件编码（默认：`utf8`） |

### ✏️ `win_admin_write`

以管理员权限写入文件。父目录不存在时自动创建。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `filePath` | string | ✅ | 文件的绝对路径 |
| `content` | string | ✅ | 要写入的内容 |
| `encoding` | string | ❌ | 文件编码（默认：`utf8`） |

### 🛠️ `win_fix_acl`

使用 `takeown` 和 `icacls` 夺取文件/目录所有权并授予管理员完全控制权限。

| 参数 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `targetPath` | string | ✅ | 文件或目录的绝对路径 |

---

## 🏗️ 架构

```
┌──────────────┐    stdio     ┌──────────────────┐
│  Claude Code │ ◄──────────► │  WinElevate-MCP  │
│  (AI Agent)  │   JSON-RPC   │  (Node.js MCP)   │
└──────────────┘              └────────┬─────────┘
                                       │
                              ┌────────▼─────────┐
                              │  Windows 管理员   │
                              │  • fs.readFile    │
                              │  • fs.writeFile   │
                              │  • takeown/icacls │
                              └──────────────────┘
```

---

## ⚠️ 安全须知

本工具提供**管理员级文件访问**，请负责任地使用：

- 🎯 仅在标准操作彻底失败时才使用
- 🔍 审查 AI 在受保护目录中的操作
- 🚫 不要将此服务器暴露在不可信网络中
- 🛡️ 在受控的开发环境中运行

---

## 🤝 贡献

欢迎贡献代码！流程如下：

1. 🍴 Fork 本仓库
2. 🌿 创建特性分支 (`git checkout -b feature/awesome`)
3. 💾 提交更改 (`git commit -m '添加超棒功能'`)
4. 📤 推送分支 (`git push origin feature/awesome`)
5. 🎁 发起 Pull Request

---

## 📄 许可证

本项目基于 [MIT 许可证](LICENSE) 开源。

---

<div align="center">

**用 ❤️ 为拒绝被权限拖慢脚步的 Windows 开发者而构建。**

</div>
