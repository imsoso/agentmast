# AgentMast 编码交接

从 [文档索引](./README.md) 找设计与架构，从 [路线图](./roadmap.md) 找架构收敛、技术验收和公开发布待办。GitHub 仓库为 `imsoso/agentmast`，产品名是 AgentMast，npm 包名和 CLI 命令均为 `agentmast`。

## 接手时的状态（2026-12-04 实操纠偏更新）

- **产品基线**：`agentmast@0.1.1` 已发布到 npm，GitHub 仓库 `imsoso/agentmast` 已公开。用 `npx agentmast demo` 体验预设剧本，用 `agentmast up` 启动实时看板。历史项目名仍用于本地仓库目录与 `~/.agentdeck` 状态目录。
- **核心架构与零摩擦铁律（见 [ADR-006](./decisions.md#adr-006-四平台审批架构原生自动审批优先按上游边界分工单看板收敛)、[ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起) 与 [architecture.md](./architecture.md)）**：
  1. 一张本地看板 + Telegram 统一接管 4 个平台（Claude Code、Codex、ZCode、Antigravity）工作流；**不自建 `PreToolUse` 正则拦截器抢跑原生自动审批**，先跑各端原生沙箱与自动审核（如 Codex `Approve for me`），真正要人类拍板时才接管，并覆盖单次、会话级与「批准类似请求」。
  2. **彻底禁止网页端「手动敲配对码（`agentmast pair`）+ 手动填 `cwd` 路径新建会话 + 手动选/输 `threadId` 勾选 Resume + 网页聊天输入框」**：实操验证确认这套交互不可用。会话必须永远从用户原本的终端 / IDE 发起，看板体验必须是 **0 手动配对、0 填路径、0 输 Session ID**。
- **四平台当前进度与首要改造**：
  - **Claude Code / ZCode**：已实现终端/桌面零感发起 + `PermissionRequest` Hook 接管（待补 `permission_suggestions` → `updatedPermissions` 同类授权与 TG 工具覆盖面）。
  - **Codex（当前 P0 改造对象）**：现有分支实现了 `--stdio` 受管审批校验，但捆绑了不可用的网页配对/新建/Resume/聊天表单。下一步 P0 需**拆除网页表单与手动配对，改为本机共享 `codex app-server --listen ws://` + 透明终端命令 `agentmast codex`（直接继承当前目录运行原生 `codex --remote` TUI）**，复用已有审批上下文校验与主看板 `SessionCard`。
  - **Antigravity**：Hook 已接入活动与 transcript Token 观测；人工审批待实现透明 `agentmast acp-proxy`（包装 `agy acp` 供 ACP 编辑器调用），**同样不在网页做新建或加载会话表单**。
- **接手首要待办**：严格按 [四平台统一看板与同类授权改造待办](./roadmap.md#四平台统一看板与同类授权改造待办) 的 P0 → P1 → P2 顺序推进。

## 复制到新编码对话的 Prompt

```text
接手 AgentMast 的后续编码。当前工作区应为 AgentMast 仓库根目录，GitHub 仓库为 imsoso/agentmast，npm 包和 CLI 都叫 agentmast。

先读项目 AGENTS.md、docs/README.md、docs/handoff.md、docs/decisions.md（重点看 ADR-006 与 ADR-007）、docs/architecture.md（重点看 §6.3 与 §9）和 docs/roadmap.md，检查 Git 状态与当前分支提交。

严格遵守 ADR-007 零摩擦交互原则：不要保留或继续打磨网页端的手动配对码（agentmast pair）、工作目录（cwd）新建表单、threadId 恢复确认框和网页发消息聊天框。会话一律从用户原终端或 IDE 发起（Codex 走本机共享 codex app-server --listen ws:// + 透明 agentmast codex 启动原生 TUI；Antigravity 走透明 agentmast acp-proxy 包装 agy acp），看板与 Telegram 只负责状态/Token 观测、审批（含单次/会话级/同类规则）与阻塞答题。

按 docs/roadmap.md 的「四平台统一看板与同类授权改造待办」从 P0 开始每次推进一个可独立验证的任务。涉及代码改动时运行 npm run typecheck、npm test 和 npm run build，并把完成状态和验收结果同步回 docs/roadmap.md。需要发布 npm 或推送远端时由我另行确认。
```
