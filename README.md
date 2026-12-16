<div align="center">

# AgentMast

**A local-first dashboard and Telegram remote for parallel AI coding agents.**

[![npm version](https://img.shields.io/npm/v/agentmast)](https://www.npmjs.com/package/agentmast)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

English · [简体中文](docs/README.zh-CN.md) · [npm](https://www.npmjs.com/package/agentmast)

![AgentMast Demo](docs/assets/demo-tour.gif)

</div>

AgentMast lets you monitor parallel **Claude Code**, **Codex**, **ZCode**, and **Antigravity** sessions from one local dashboard—see which agent is running, waiting for input, or blocked on a permission request, and handle supported approvals in your browser or paired Telegram chat.

## Try the demo

With Node.js 20 or later, run:

```sh
npx agentmast demo
```

The demo opens a local dashboard with simulated sessions, approvals, and a Token Race. Press `R` to replay. It runs without agent accounts or a Telegram bot.

To run the demo in Docker from a source checkout:

```sh
docker build -t agentmast .
docker run --rm -p 127.0.0.1:7788:7788 agentmast demo
```

Open [http://localhost:7788](http://localhost:7788). The image supports demo mode only; it does not connect to local agents or Telegram. Keep the published port on loopback when using the demo on a shared network.

## Monitor your sessions

```sh
npm install -g agentmast
agentmast install-hooks --codex
agentmast up

# In a project terminal, start the native Codex client through AgentMast:
agentmast codex
```

Codex starts reporting sessions after you review and trust the AgentMast hooks.

- **Codex Desktop** — Open **Settings → Hooks** directly if no review prompt appears. Review and trust the AgentMast hooks.
- **Codex CLI** — Open an interactive local session, enter `/hooks`, and review and trust the AgentMast hooks.

Start `agentmast codex` in a project directory to keep the native Codex terminal and make supported command, permission, and verified file approvals available on the authorized dashboard and Telegram. Use `agentmast codex resume` for Codex’s native session picker. `agentmast up` opens the dashboard with an automatically granted short-lived credential; run `agentmast open` to reopen it. Independent Codex Desktop sessions remain observable through hooks and retain their own approvals. For ACP-compatible Antigravity editors, wrap `agy acp` with `agentmast acp-proxy -- agy acp` for single-use remote approvals. For another agent, install the corresponding hooks:

| Agent | Hook / bridge | Permissions | Session tokens |
| --- | --- | --- | --- |
| Claude Code | `agentmast install-hooks` | Web; Telegram for eligible `Read`, `Bash`, `Write`, and `Edit` requests (and `permission_suggestions` when provided) | Automatic |
| Codex | `agentmast install-hooks --codex` + `agentmast codex` | `agentmast codex`: commands (single-use, persistent prefix, session scope), permissions (turn/session), and verified file changes in terminal, web, or Telegram; independent Desktop stays in Codex | Automatic |
| ZCode | `agentmast install-hooks --zcode` | Web & Telegram for eligible `Read`, `Bash`, `Write`, and `Edit` requests when a native tool call ID is present | Automatic (requires `sqlite3`) |
| Antigravity | `agentmast install-hooks --antigravity` / `agentmast acp-proxy` | `acp-proxy`: single-use ACP approvals in IDE, web, or Telegram; independent Desktop/CLI stays in Antigravity | Automatic when a transcript is present |

Review workspace hooks where your agent requires trust. The `--project` flag scopes installation to the current project. Use `agentmast uninstall-hooks` with the same provider flag and scope to remove AgentMast's hooks.

### Approve from your phone

Create a bot with BotFather, then run `agentmast telegram setup` and follow the pairing instructions for a private chat. Start or restart `agentmast up` after pairing. Normal tool activity stays on the board. Telegram receives approval messages for requests that enter AgentMast's approval flow, plus reminders to answer questions in their native client when no remote form is available. If AgentMast is unavailable or times out, continue in the agent's native permission flow.

For desktop reminders about pending approvals and questions, turn on **Notifications** in the Live dashboard and allow the browser to show system notifications. Keep the dashboard tab open in the background. If no banner appears, check browser and system notification permissions, Focus or Do Not Disturb, and screen-sharing settings. Clicking a reminder brings the matching approval or session into view. Claude Code questions can be answered on the dashboard or in a paired Telegram chat; other questions are answered in their native client.

On the dashboard, the newest pending approval has solid number badges: press **1** to approve, **2** to reject, **3** to write feedback, or **4** to return to the native client when available. Older approvals have dim badges. Keyboard shortcuts do not run while typing.

With the dashboard closed, a working Telegram approval card can still handle the request. If no approval channel can handle it, AgentMast returns control to the agent's native prompt. Pending web approvals have a three-second reconnection window when the last dashboard tab closes.

Codex’s native rules and automatic reviewer run first. For sessions started with `agentmast codex`, supported human approvals (including single-use commands, persistent command prefixes, session-scoped commands/permissions, and verified file changes) can be handled in the terminal, the authorized dashboard, or paired Telegram. Unsupported requests (such as `grantRoot`, non-blocking questions, and unverified managed-network policy amendments) and independent Desktop sessions stay in Codex. For supported native approvals shown by AgentMast, **Use ZCode** returns the request to ZCode, where broader permission choices may be available.

Claude Code and ZCode permission requests can be handled on the dashboard; eligible `Read`, `Bash`, `Write`, and `Edit` requests with complete, bounded previews (and validated `permission_suggestions` when provided by the client) also receive Telegram buttons. Other requests are reviewed on the dashboard or returned to the native client. Interactive question and plan tools use their own native flows. An existing installation must refresh its hooks with `agentmast install-hooks` and start a new session.

For Antigravity, `agentmast acp-proxy -- agy acp` arbitrates single-use `session/request_permission` decisions between the ACP editor, the dashboard, and Telegram. `allow_always` remains closed to remote channels until upstream exposes a verifiable persistence scope.

### Read your usage

Session cards show tokens reported by supported agents. In a source build, Token Race groups live totals by session or by agent. Load a recorded benchmark with `agentmast up --benchmark dataset.json` to compare repeat runs of the same task. The demo's comparison is simulated.

### Architecture

```mermaid
flowchart LR
  CC["Claude Code / ZCode\n(Hooks + PermissionRequest)"] --> HK["dist/hook.js"]
  CX["Codex TUI\n(agentmast codex)"] <-->|"Local WS proxy"| BUS
  AG["Antigravity ACP\n(agentmast acp-proxy)"] <-->|"Stdio JSON-RPC"| BUS
  OBS["Antigravity / Codex Desktop\n(Hooks only)"] --> HK
  HK --> BUS["AgentMast Daemon\n(Bus + State Machine)"]
  TR["Local Transcripts / SQLite"] --> BUS
  BUS <--> WEB["Local Web Dashboard\n(127.0.0.1 + Operator Token)"]
  BUS <--> TG["Telegram Bot\n(Long Polling)"]
```

### Where data goes

The dashboard listens on loopback. AgentMast stores local configuration and the normalized event log under `~/.agentdeck`. When Telegram is enabled, the bot sends supported permission previews, Claude Code questions, and privacy-limited input reminders to the paired chat. A preview may include a command or file path; questions and answers may contain sensitive information. [Architecture and security model](docs/architecture.md)

## Security boundary

AgentMast is a notification and confirmation channel, not a security boundary. It helps you answer a permission request when you are away from your computer; it does not decide whether a command is safe, and it does not stop a model from reaching the same effect through scripts or indirect calls. Matching command text alone cannot do that reliably, so AgentMast only forwards requests that the client already asks a human to confirm.

For real protection, restrict the environment the agent runs in:

- Run agents under an account with minimal privileges.
- Expose only the directories the task needs.
- Review the full command and target by hand before approving high-risk actions such as changing services or deleting directories.
- For remote machines, such as older Windows hosts, first confirm that a reachable channel to the machine exists. AgentMast only covers local sessions where its hooks are installed.

## FAQ

- **Why don’t `Antigravity.app` Desktop or standalone `agy` CLI `Approve` dialogs appear on the dashboard or Telegram?**
  Antigravity Hooks do not expose a `PermissionRequest` or permission-prompt notification event, so native dialogs in `Antigravity.app` or standalone `agy` stay in the native window while the card remains `running`. For remote single-use approvals, wrap `agy acp` with `agentmast acp-proxy -- agy acp` in an ACP-compatible editor.
- **Why don’t independent Codex Desktop approvals appear on the dashboard?**
  Codex’s `PermissionRequest` Hook runs before its built-in automatic reviewer (`approvalsReviewer`), so AgentMast keeps independent Desktop windows observable via hooks without intercepting their approvals. Start `agentmast codex` in your project terminal to handle supported approvals from the terminal, dashboard, or Telegram.
- **Why does another browser or tab show `Agent session` and `Token usage unavailable`?**
  Unauthenticated tabs only receive redacted session data. Run `agentmast open` to authorize your browser; additional tabs opened in the same browser automatically share the short-lived credential in memory.

## Build from source

```sh
npm install
npm run typecheck
npm test
npm run build
node packages/cli/dist/bin.js demo
```

[Project docs](docs/README.md) · [Roadmap](docs/roadmap.md) · [MIT license](LICENSE)
