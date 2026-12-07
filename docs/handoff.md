# AgentMast 编码交接

从 [文档索引](./README.md) 找设计与架构，从 [路线图](./roadmap.md) 找架构收敛、技术验收和公开发布待办。GitHub 仓库为 `imsoso/agentmast`，产品名是 AgentMast，npm 包名和 CLI 命令均为 `agentmast`。

## 接手时的状态（2026-12-04 实操纠偏更新）

- **产品基线**：`agentmast@0.1.1` 已发布到 npm，GitHub 仓库 `imsoso/agentmast` 已公开。用 `npx agentmast demo` 体验预设剧本，用 `agentmast up` 启动实时看板。历史项目名仍用于本地仓库目录与 `~/.agentdeck` 状态目录。
- **核心架构与零摩擦铁律（见 [ADR-006](./decisions.md#adr-006-四平台审批架构原生自动审批优先按上游边界分工单看板收敛)、[ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起) 与 [architecture.md](./architecture.md)）**：
  1. 一张本地看板 + Telegram 统一接管 4 个平台（Claude Code、Codex、ZCode、Antigravity）工作流；**不自建 `PreToolUse` 正则拦截器抢跑原生自动审批**，先跑各端原生沙箱与自动审核（如 Codex `Approve for me`），真正要人类拍板时才接管，并覆盖单次、会话级与「批准类似请求」。
  2. **彻底禁止网页端「手动敲配对码（`agentmast pair`）+ 手动填 `cwd` 路径新建会话 + 手动选/输 `threadId` 勾选 Resume + 网页聊天输入框」**：实操验证确认这套交互不可用。会话必须永远从用户原本的终端 / IDE 发起，看板体验必须是 **0 手动配对、0 填路径、0 输 Session ID**。
- **四平台当前进度与首要改造**：
  - **Claude Code / ZCode**：已实现终端/桌面零感发起 + `PermissionRequest` Hook 接管；网页与 Telegram 可选择完整展示的原生权限建议并通过 `updatedPermissions` 原样回传，未知授权范围只能在原客户端选择。
    ZCode 4.0.0 官方源码当前未将内部 `suggestedPermissionUpdates` 传给 PermissionRequest Hook；隔离真实 CLI 的 Bash 请求实测也未包含建议字段，因此不能向远端提供该请求的同类授权选项。
    2026-12-07：ZCode 4.0.0 已通过真实模型 + 真机 Telegram 验收（Telegram 批准执行与终端先拒绝收敛）；Claude Code 因本机无订阅暂缓真实终端验收。
  - **Codex（P0 双向门禁和 P0-2 已完成）**：`agentmast codex` 通过 daemon 串联代理保留原生 TUI；单次命令审批可由终端、鉴权网页或 Telegram 抢先处理。真实终端/TG 双向测试、原生 `resume` 与看板断线回退已验证，独立 Codex Desktop 当前会话并行可用。网页建会话、恢复、聊天及手动配对已移除；`agentmast up` / `agentmast open` 通过一次性票据自动授予 30 分钟网页凭据。代理会话已通过 `Bus` 发布状态并复用统一 `ApprovalList`；未知或上下文不完整的审批仍回原客户端。已补充修复 Telegram 直接数字文本回复（仅有一条待处理请求时无需引用原消息）并过滤 Codex `ephemeral: true` 内部线程。
  - **Antigravity**：Hook 已接入活动与 transcript Token 观测（Antigravity Desktop 桌面端通过 Hook 同步状态与 Token，审批仍在桌面端原生处理）；`agentmast acp-proxy` 已具备保守的单次审批串联仲裁与 `transcript.jsonl` Token / 回复摘录同步。真实 `agy acp` 在临时 Gemini 配置、合成密钥及本地模拟模型下，通过真实 daemon 和认证看板 WebSocket 验证远程批准、模拟 IDE 抢先拒绝、旧审批失效以及真实 Antigravity Token 同步；真实 ACP 客户端与真机 Telegram 审批仍待验收。`allow_always` 生效范围单列验收，不在网页做新建或加载会话表单。
- **接手首要待办**：P0 收敛、审批卡片字体调整、Antigravity `acp-proxy` Token 同步、Telegram `Read`/`Bash`/`Write`/`Edit` 有界审批放开（含呈现摘要校验）以及 Codex 按能力协商与载荷结构门控已实现并通过自动化验证；P1 Codex 持久命令前缀及 ZCode 4.0.0 真实模型 + 真机 Telegram 已完成验收。继续按 [四平台统一看板与同类授权改造待办](./roadmap.md#四平台统一看板与同类授权改造待办) 完成以下真机 / 真实模型验收，以及剩余 P2 事项：
  - **Codex 真实 Telegram 验收**：会话权限（`Grant for this session`）及命令 / 主机会话选项（`Allow command for session` / `Allow host for session`）。
  - **Claude Code 真实客户端与 Telegram 验收**：同类授权建议（`permission_suggestions`）与 `Edit`/`Write`/`Bash` 在真实客户端和 Telegram 中的审批（本机无订阅，暂缓）。
  - **Antigravity 真实客户端与 Telegram 验收**：桌面端 Hook 状态 / Token 同步（需在有效 30 分钟操作者凭据下查看）及 `agentmast acp-proxy` 在真实 ACP 客户端与 Telegram 中的单次审批；通过后再推进 P2 `allow_always` 生效范围验收。
  - **Codex 托管网络规则修订（P2）**：已在 `0.173.0-alpha.4.1` 核对 `proposedNetworkPolicyAmendments` / `applyNetworkPolicyAmendment` 结构，待在有受管网络 `requirements.toml` 的环境下验证实际效果后再开放。

## 复制到新编码对话的 Prompt

```text
接手 AgentMast 的后续编码。当前工作区应为 AgentMast 仓库根目录，GitHub 仓库为 imsoso/agentmast，npm 包和 CLI 都叫 agentmast。

先读项目 AGENTS.md、docs/README.md、docs/handoff.md、docs/decisions.md（重点看 ADR-005、ADR-006、ADR-007）、docs/architecture.md（重点看 §5.3、§6.3 与 §9）和 docs/roadmap.md，检查 Git 状态与当前分支提交。

严格按 docs/roadmap.md「四平台统一看板与同类授权改造待办」的顺序推进：P0 已完成，从 P1 Codex 同类命令与会话级授权开始。保留原生审核先行和用户明确选择授权范围的约束。

涉及代码改动时运行 npm run typecheck、npm test 和 npm run build，并把完成状态和验收结果同步回 docs/roadmap.md。需要发布 npm 或推送远端时由我另行确认。
```
