<div align="center">

# AgentMast

**并行 AI 编码 Agent 的本地优先统一看板与 Telegram 远程审批遥控器。**

[![npm version](https://img.shields.io/npm/v/agentmast)](https://www.npmjs.com/package/agentmast)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../LICENSE)

[English](../README.md) · 简体中文 · [npm](https://www.npmjs.com/package/agentmast)

![AgentMast Demo](./assets/demo-tour.gif)

</div>

AgentMast 让你在一个本地看板里同时盯住 **Claude Code**、**Codex**、**ZCode** 和 **Antigravity** 会话：实时看到哪个任务在运行、等输入或卡在权限确认，并在浏览器或已配对的 Telegram 私聊里处理受支持的审批请求。

## 先看 Demo

在装有 Node.js 20 或更新版本的环境中运行：

```sh
npx agentmast demo
```

浏览器会打开本地看板，播放模拟会话、审批和 Token 对比。按 `R` 重播。体验 Demo 无需登录 Agent 或配置 Telegram。

## 接入真实会话

```sh
npm install -g agentmast
agentmast install-hooks --codex
agentmast up

# 在项目终端通过 AgentMast 启动原生 Codex
agentmast codex
```

Codex 需要审核并信任 AgentMast 的 Hook，才会开始上报会话。

- **Codex 桌面端**可打开 **设置 → Hooks**，审核并信任 AgentMast 的 Hook。安装后即使没有出现提示，也可以直接打开设置。
- **Codex CLI** 可在本地交互会话输入 `/hooks`，审核并信任 AgentMast 的 Hook。

在项目目录运行 `agentmast codex` 可保留原生终端，并在鉴权看板或 Telegram 处理支持的命令、权限和文件审批；用 `agentmast codex resume` 打开原生会话选择器。`agentmast up` 会自动授权并打开看板，重开时运行 `agentmast open`。独立 Codex Desktop 继续通过 Hook 观测，并在原端审批。支持 ACP 的 Antigravity 编辑器可通过 `agentmast acp-proxy -- agy acp` 接入单次远程审批。其他客户端使用对应的安装命令。

| 客户端 | Hook / 桥接 | 权限确认 | 会话 Token |
| --- | --- | --- | --- |
| Claude Code | `agentmast install-hooks` | 网页审批；预览完整的 `Read` / `Bash` / `Write` / `Edit` 及客户端提供的 `permission_suggestions` 可用 Telegram 审批 | 自动统计 |
| Codex | `agentmast install-hooks --codex` + `agentmast codex` | `agentmast codex` 支持命令（单次、持久前缀、会话级）、权限（单轮/会话级）及已验证文件变更的三端审批；独立桌面会话回原端处理 | 自动统计 |
| ZCode | `agentmast install-hooks --zcode` | 请求带原生调用 ID 时可在网页处理；预览完整的 `Read` / `Bash` / `Write` / `Edit` 可用 Telegram 按钮 | 自动统计（需 `sqlite3`） |
| Antigravity | `agentmast install-hooks --antigravity` / `agentmast acp-proxy` | `acp-proxy` 支持 IDE、网页和 Telegram 单次 ACP 审批；独立桌面端/CLI 回原端确认 | 有 transcript 时自动统计 |

客户端要求信任项目 Hook 时，先在客户端检查并信任。安装加 `--project` 可限定在当前项目。卸载时使用 `agentmast uninstall-hooks` 和安装时相同的客户端参数及作用范围。

## 配对 Telegram

在 BotFather 创建机器人，运行 `agentmast telegram setup`，按终端提示在私聊完成配对。配对后启动或重启 `agentmast up`。普通工具活动显示在看板上。Telegram 接收进入 AgentMast 审批流程的请求，预览可能包含命令或文件路径；无法远程回答的提问会发送回原客户端的提醒，不包含问题或答案正文。超时或服务离线时，回客户端原生界面继续确认。

需要待审批和提问的桌面提醒时，在 Live 看板点 **Notifications** 并允许浏览器发送系统通知。看板标签页可以留在后台。如果横幅未出现，请检查浏览器和系统通知权限、专注模式或勿扰模式，以及屏幕共享设置。点击通知会跳到对应的审批或会话。Claude Code 的问题可在网页或已配对的 Telegram 中回答，其他客户端的问题仍需回原客户端。

网页中最新待审批请求的数字为实色：按 **1** 批准、**2** 拒绝、**3** 写反馈，支持时按 **4** 回原客户端。其他请求的数字为灰色，输入文字时不会触发快捷键。

关掉看板后，只有可用的 Telegram 审批卡才能继续远程处理。Telegram 未配对、投递失败或无法接收按钮回调时，AgentMast 会把请求交回客户端原生审批。已经等待的审批会给看板刷新留 3 秒重连时间。

## 架构概览

```mermaid
flowchart LR
  CC["Claude Code / ZCode\n(Hooks + PermissionRequest)"] --> HK["dist/hook.js"]
  CX["Codex 原生终端\n(agentmast codex)"] <-->|"本地 WS 串联代理"| BUS
  AG["Antigravity ACP\n(agentmast acp-proxy)"] <-->|"Stdio JSON-RPC"| BUS
  OBS["Antigravity / Codex 桌面端\n(仅 Hook 观测)"] --> HK
  HK --> BUS["AgentMast Daemon\n(事件总线 + 统一状态机)"]
  TR["本地 Transcript / SQLite"] --> BUS
  BUS <--> WEB["本地网页看板\n(127.0.0.1 + 短时凭据)"]
  BUS <--> TG["Telegram Bot\n(长轮询)"]
```

## 查看 Token

会话卡展示已接入客户端的会话用量。本地源码构建的 Token Race 支持按会话或按 Agent 汇总实时用量。用 `agentmast up --benchmark dataset.json` 导入对照数据后，可比较同一任务的多次运行。Demo 使用模拟数据。

看板仅监听本机回环地址，配置和会话事件日志保存在 `~/.agentdeck`。开启 Telegram 后，支持的审批预览和 Claude Code 问题会发往已配对的私聊，问题和答案可能含有敏感信息。[架构与安全模型](./architecture.md)

## 安全边界

AgentMast 是通知和确认通道，不是安全边界。它解决的是人不在电脑前时如何确认权限请求，不判断命令是否安全，也挡不住模型改用脚本或间接调用达到同样效果。只匹配命令文本无法可靠做到这一点，所以 AgentMast 只转发客户端本来就要人确认的请求。

要真正限制风险，应收紧 Agent 的运行环境：

- 用权限最小的账户运行 Agent。
- 只开放任务必需的目录。
- 改服务、删目录等高危操作，批准前必须亲自看完整命令和目标。
- 远端机器（例如老 Windows）要先确认有可达的通道。AgentMast 目前只覆盖已安装 Hooks 的本机会话。

## 常见问题（FAQ）

- **为什么 `Antigravity.app` 桌面端或直接终端运行 `agy` 弹出 `Approve` 时，网页和 Telegram 没有反应？**
  Antigravity 官方 Hooks 目前只提供生命周期事件，没有 `PermissionRequest` 或权限弹窗通知事件，因此桌面端和独立 `agy` 弹窗时看板会停留在 `running`，需回原窗口点击确认。如需远程审批，请在支持 ACP 的编辑器中通过 `agentmast acp-proxy -- agy acp` 启动。
- **为什么独立启动的 Codex Desktop 弹窗也不走看板？**
  Codex 的 `PermissionRequest` Hook 触发早于其内置自动审核（`approvalsReviewer`），为避免抢跑原生自动审批，独立桌面端仅做 Hook 观测；在项目终端用 `agentmast codex` 启动即可在终端、看板和 Telegram 处理受支持审批。
- **为什么在另一个浏览器打开 `127.0.0.1:7788` 只显示 `Agent session` 和 `Token usage unavailable`？**
  未持有效短时凭据的页面只会看到脱敏状态。运行 `agentmast open` 即可在常用浏览器打开已授权页面；同一浏览器内再开的新标签页会自动在内存中同步该凭据。

[源码构建](../README.md#build-from-source) · [项目文档](./README.md) · [路线图](./roadmap.md) · [MIT 许可](../LICENSE)

Codex 原生自动审核和规则先行；`agentmast codex` 会话中真正需要人工批准的受支持请求（单次命令、持久命令前缀、会话级命令/权限及已验证的文件变更）可在终端、鉴权看板或 Telegram 处理。未支持请求（如 `grantRoot`、非阻塞提问及未验证的托管网络规则）和独立 Desktop 会话仍回原端处理。支持的 ZCode 审批可点 **Use ZCode** 回到客户端，查看是否提供更广的授权范围。

Claude Code 与 ZCode 权限请求支持网页审批；预览完整且长度受限的 `Read`、`Bash`、`Write`、`Edit` 请求（以及客户端提供的已校验 `permission_suggestions`）也会提供 Telegram 按钮，其他请求在网页查看或返回原客户端。提问和计划工具使用各自的交互流程。已有安装需重新执行 `agentmast install-hooks` 并开启新会话。

Antigravity 可通过 `agentmast acp-proxy -- agy acp` 在 ACP 编辑器、网页看板与 Telegram 之间对单次 `session/request_permission` 进行仲裁；`allow_always` 在上游提供可验证的作用域前暂不对远程渠道开放。
