# AgentMast 编码交接

从 [文档索引](./README.md) 找设计与架构，从 [路线图](./roadmap.md) 找架构收敛、技术验收和公开发布待办。GitHub 仓库为 `imsoso/agentmast`，产品名是 AgentMast，npm 包名和 CLI 命令均为 `agentmast`。

## 接手时的状态（2026-12-04 更新）

- **产品基线**：`agentmast@0.1.1` 已发布到 npm，GitHub 仓库 `imsoso/agentmast` 已公开。用 `npx agentmast demo` 体验预设剧本，用 `agentmast up` 启动实时看板。历史项目名仍用于本地仓库目录与 `~/.agentdeck` 状态目录。
- **核心架构原则（见 [ADR-006](./decisions.md#adr-006-四平台审批架构原生自动审批优先按上游边界分工单看板收敛) 与 [architecture.md](./architecture.md)）**：用一张本地看板 + Telegram 统一接管 4 个平台（Claude Code、Codex、ZCode、Antigravity）工作流；**不自建 `PreToolUse` 正则拦截器抢跑原生自动审批**，一律先走各端原生沙箱与自动审核（如 Codex `Approve for me`、Antigravity Auto/Sandbox），只在真正需要人类拍板时接管，并覆盖单次、会话级与「类似的所有请求」放行。
- **四平台当前进度与待收敛双轨**：
  - **Claude Code / ZCode**：通过原生 `PermissionRequest` Hook 接入主看板与受限 Telegram 审批（Claude 的 `permission_suggestions` → `updatedPermissions` 同类授权及 TG 非 `Bash`/`Read` 预览待补齐）。
  - **Codex**：原生 Hook 因早于自动审核仅做观测；`codex app-server` 已在本地分支实现受管线程、鉴权网页与 Telegram 的命令/文件/本轮权限审批及阻塞答题，但目前做成独立的 `SharedSessions` + `ManagedCodex.tsx` 底栏，尚未合流进主看板 `Bus`，且缺 `proposedExecpolicyAmendment` 同类规则批准与存在 `suppressCodexHook` 全局误屏蔽问题。
  - **Antigravity**：Hook 已接入活动与 transcript Token 观测，人工审批待基于合流后的受管协议适配器接入 `agy acp`（`session/request_permission`）。
- **接手首要待办**：优先查看 [四平台统一看板与同类授权改造待办](./roadmap.md#四平台统一看板与同类授权改造待办)（先修 P0 `suppressCodexHook` 误伤与受管会话合流回主看板，再补 P1 各端同类/会话级授权与 `agy acp`），并同步推进 [Codex app-server 后续待办](./roadmap.md#codex-app-server-后续待办) 中的真机验收。

## 复制到新编码对话的 Prompt

```text
接手 AgentMast 的后续编码。当前工作区应为 AgentMast 仓库根目录，GitHub 仓库为 imsoso/agentmast，npm 包和 CLI 都叫 agentmast。

先读项目 AGENTS.md、docs/README.md、docs/handoff.md、docs/decisions.md（重点看 ADR-006）、docs/architecture.md（重点看 §6 与 §9）和 docs/roadmap.md，检查 Git 状态与当前分支提交，保留已有改动。注意早期 PreToolUse 正则策略拦截与 node-pty 已废弃，不要回退到旧方案，也不要再拆独立于主看板之外的子面板。

按 docs/roadmap.md 的「四平台统一看板与同类授权改造待办」与「Codex app-server 后续待办」按优先级每次推进一个可独立验证的任务（优先处理 P0 止血与主看板合流，或按我指定的条目推进）。有账号或真机步骤需要我介入时，先完成隔离单测/集成测试与可独立验证的部分。

涉及代码或包元数据的改动，从仓库根目录运行 npm run typecheck、npm test 和 npm run build，并验证改动对应的 CLI 或界面入口。把已完成任务和实际验收结果同步更新到 docs/roadmap.md。需要发布 npm 或对外发文章时，由我另行确认。
```
