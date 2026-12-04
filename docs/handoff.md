# AgentMast 编码交接

从 [文档索引](./README.md) 找设计与架构，从 [路线图](./roadmap.md) 找架构收敛、技术验收和公开发布待办。GitHub 仓库为 `imsoso/agentmast`，产品名是 AgentMast，npm 包名和 CLI 命令均为 `agentmast`。

## 接手时的状态（2026-12-04 实操纠偏更新）

- **产品基线**：`agentmast@0.1.1` 已发布到 npm，GitHub 仓库 `imsoso/agentmast` 已公开。用 `npx agentmast demo` 体验预设剧本，用 `agentmast up` 启动实时看板。历史项目名仍用于本地仓库目录与 `~/.agentdeck` 状态目录。
- **核心架构与零摩擦铁律（见 [ADR-006](./decisions.md#adr-006-四平台审批架构原生自动审批优先按上游边界分工单看板收敛)、[ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起) 与 [architecture.md](./architecture.md)）**：
  1. 一张本地看板 + Telegram 统一接管 4 个平台（Claude Code、Codex、ZCode、Antigravity）工作流；**不自建 `PreToolUse` 正则拦截器抢跑原生自动审批**，先跑各端原生沙箱与自动审核（如 Codex `Approve for me`），真正要人类拍板时才接管，并覆盖单次、会话级与「批准类似请求」。
  2. **彻底禁止网页端「手动敲配对码（`agentmast pair`）+ 手动填 `cwd` 路径新建会话 + 手动选/输 `threadId` 勾选 Resume + 网页聊天输入框」**：实操验证确认这套交互不可用。会话必须永远从用户原本的终端 / IDE 发起，看板体验必须是 **0 手动配对、0 填路径、0 输 Session ID**。
- **四平台当前进度与首要改造**：
  - **Claude Code / ZCode**：已实现终端/桌面零感发起 + `PermissionRequest` Hook 接管（待补 `permission_suggestions` → `updatedPermissions` 同类授权与 TG 工具覆盖面）。
  - **Codex（当前 P0 首要任务，先通新链路再拆旧入口）**：
    - 进行中：`agentmast codex` 已经由 daemon 按需启动独立 app-server 和本机鉴权代理，继承终端目录并透传参数；代理会话与命令审批已接入鉴权看板及 Telegram，严格按已确认的会话身份去重。真实 Codex app-server 配协议测试客户端、隔离 AgentMast 状态与临时项目的实测中，鉴权看板批准后上游通知收尾、turn 完成且测试文件创建；客户端先答也完成并收到上游收尾。真实请求的 `environmentId: "local"` 已在两端展示并有回归测试。Telegram 显示了完整请求与 Allow once，但电脑操作工具点击时报 `AXError.failure`；macOS Terminal 则被电脑操作工具拒绝访问，故 Telegram 实际点击、真实原生 TUI 双向审批、原生 `resume` 选择器、断线回退和 Desktop 共存仍未通过验收。协议测试客户端不能替代原生 TUI，P0-1 保持未完成。
    1. **P0-1 先验证串联请求路径代理闭环**：daemon 位于原生 TUI 实际请求路径上（`codex --remote ws://127.0.0.1:<proxy-port>` ↔ `daemon` ↔ `codex app-server`，使用独立本机代理令牌），提供 `agentmast codex` 继承当前项目目录与原生 `resume` 选择器。必须跑通双向验收场景：在项目目录运行 `agentmast codex` 从原生 TUI 发起会话，先在 Telegram 批准一条真实人工请求（终端继续运行且看板收尾），再反过来从终端批准一次（上游只收到一次答复且 Telegram 旧按钮立即失效），同时实测原生 `resume` 选择器、断线回退与独立未桥接 Desktop 会话共存。
    2. **P0-2 同批拆旧并切换自动网页凭据**：上述闭环通过的同一交付批次，移除网页新建、恢复、发消息路由及手动 6 位码 `agentmast pair` 弹窗；保留服务端对受控正文与决定的强制凭据校验，改由启动命令自动签发一次性引导票据换取短时网页凭据（0 手动配对）。
  - **Antigravity**：Hook 已接入活动与 transcript Token 观测；人工审批待实现串联仲裁代理 `agentmast acp-proxy`（首期验证 IDE 与远程渠道并存时仅向 `agy acp` 回传一次原始 `optionId`，`allow_always` 生效范围单列验收，不在网页做新建或加载会话表单）。
- **接手首要待办**：严格按 [四平台统一看板与同类授权改造待办](./roadmap.md#四平台统一看板与同类授权改造待办) 的 P0-1 → P0-2 → P1 → P2 顺序推进。

## 复制到新编码对话的 Prompt

```text
接手 AgentMast 的后续编码。当前工作区应为 AgentMast 仓库根目录，GitHub 仓库为 imsoso/agentmast，npm 包和 CLI 都叫 agentmast。

先读项目 AGENTS.md、docs/README.md、docs/handoff.md、docs/decisions.md（重点看 ADR-005、ADR-006、ADR-007）、docs/architecture.md（重点看 §5.3、§6.3 与 §9）和 docs/roadmap.md，检查 Git 状态与当前分支提交。

严格按 docs/roadmap.md「四平台统一看板与同类授权改造待办」的顺序推进：
1. 先做 P0-1：将 daemon 放在原生 Codex TUI 的实际请求路径上（agentmast codex 继承当前目录与原生 resume 选择器，使用独立代理令牌接入 daemon 串联代理），实现终端 TUI / 鉴权网页 / Telegram 对同一 requestApproval 的单次原子仲裁。先跑通双向实测门禁（TG 批准一条真实人工请求后终端继续运行且看板收尾；反过来终端批准一次后上游仅收一次答复且 TG 旧按钮失效；同时核对断线回退与未桥接独立桌面会话共存）。
2. P0-1 闭环通过后，在同一交付批次完成 P0-2：移除网页端 cwd 新建、threadId 恢复确认框、网页发消息路由及手动 6 位码配对弹窗；保留服务端对受控正文与决定的强制凭据校验，改由本机启动命令自动授予短时网页凭据（与 CLI 代理令牌隔离）。
3. 后续按序推进 P1/P2（Codex 与 Claude Code 同类/会话级授权、Antigravity acp-proxy 双端单次 optionId 仲裁等）。

涉及代码改动时运行 npm run typecheck、npm test 和 npm run build，并把完成状态和验收结果同步回 docs/roadmap.md。需要发布 npm 或推送远端时由我另行确认。
```
