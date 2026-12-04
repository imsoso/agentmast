# 技术决策记录（ADR）

2026-12-01 全部采纳推荐方案。

## ADR-001 监听机制：轻量 Hook 观测（审批策略与 PTY 部分已由 ADR-006 取代）

- **状态**：部分取代（轻量 Hook 架构保留；`PreToolUse` 自有正则拦截与 `node-pty` 屏幕抓取已废弃，见 ADR-006）
- **背景**：要感知多个 Agent 的状态，并在关键操作需要人工确认时远程处理；前提是不逆向、不改二进制，也不拖慢日常工具调用。
- **保留决定**：`hook` 子命令打包成只依赖 Node 内置模块的独立轻量入口（`dist/hook.js`），连接本机 daemon 超时快速静默退出，绝不因 AgentMast 自身故障卡死客户端。
- **演进原因**：早期设想用 `PreToolUse` + 自有正则策略拦截高危命令、用 `node-pty` 识别 Codex 屏幕提示；实测发现自有拦截会抢跑客户端原生的自动审批/沙箱策略，而各客户端现已分别提供 `PermissionRequest` Hook、`codex app-server` 与 `agy acp` 标准接口，故转向 ADR-006。

## ADR-002 Token 数据：实测 A/B 数据集 + 回放

- **状态**：已采纳
- **决定**：`agentmast bench` 在固定任务上分别跑「全量」「裁剪」两组（本机装了 Fewer 时加一组），记录真实 usage 后供面板回放。v0.1 的裁剪组**只用精简 `CLAUDE.md` + `permissions.deny` 禁止读取大目录**，prompt 和全量组完全一致；预取摘要放到 v0.2。实时会话的 token 从 transcript 读取。统计口径见 ADR-004。
- **被否方案**：
  - 本地 Proxy 实时计量：订阅登录模式下可能用不了，有合规顾虑，放到 v0.2 作为可选项。
  - 纯模拟数据：会被质疑，只用作 demo 兜底，必须标 simulated。
- **后果**：视频里的数字站得住，可以复现；代价是 D5 要投入时间做基准任务。

## ADR-003 技术栈：Node/TS 单进程 + React/Vite，用 `npx` 分发

- **状态**：已采纳
- **决定**：daemon 用 Node ≥ 20 + TypeScript，依赖尽量少（`node:http` + `ws`）；前端用 React + Vite + Tailwind v4 + Motion；最终只发一个 npm 包，Web 构建产物打包在里面。Telegram 用 grammY 长轮询。
- **被否方案**：
  - Go 单二进制 + htmx：分发体积小，但动画和 PTY 解析成本高，一周内交付有风险。
  - Telegram webhook：需要公网地址或隧道，违背「纯本地」的定位。
- **后果**：启动只需要 Node；PTY 包装器依赖原生模块，作为可选依赖单独安装，不影响 `npx agentmast demo`。`hook` 子命令打包成独立的轻量入口（只用 Node 内置模块），不受其他依赖拖累。

## ADR-004 Token 统计口径：费用为主，上下文 token 为辅

- **状态**：已采纳（2026-12-01，根据审阅新增）
- **背景**：transcript 里有四个 usage 分项，其中 `cache_read` 的单价只有普通输入的约 1/10。如果把四项按 1:1 加总作为标题数字，会被质疑「注水」。另外，流式输出会让同一条 message 的 usage 重复出现。
- **决定**：
  - 主指标 `cost_usd`：bench 取 `claude -p --output-format json` 的 `total_cost_usd`；实时会话按公开单价估算，并标注「估算」。
  - 副指标 `context_tokens` = input + cacheCreation + cacheRead + output，明细里展示四个分项。
  - 解析 transcript 时按 `message.id`（加上 `requestId`）去重。
- **被否方案**：只报总 token（会注水）；只报 input token（忽略了缓存和输出，不完整）。
- **后果**：标题数字可能比「−86%」这类宣传数字低，但站得住。视频和 README 都以费用口径为准，token 口径一并公开。

## ADR-005 安全模型：本地多通道鉴权 + 受控会话操作者凭据

- **状态**：已采纳（2026-12-01，2026-12-04 补充操作者凭据）
- **决定**：
  - 所有 HTTP 和 WS 请求校验 Host 白名单，防 DNS rebinding。
  - 普通看板请求校验本地 Origin；Hook 请求校验本地 `~/.agentdeck/token`；受管协议会话（如 `codex app-server` / 后续 `agy acp`）的敏感正文与控制动作额外校验本机一次性配对签发的 `operator-token`。
  - Telegram 配对码 5 分钟有效、最多错 5 次；仅接受已配对私聊及原消息回调。
  - 审批请求必须展示完整且未截断的审阅上下文（以内容哈希校验），超时或断连绝不自动放行。

## ADR-006 四平台审批架构：原生自动审批优先、按上游边界分工、单看板收敛

- **状态**：已采纳（2026-12-04）
- **背景**：最初用 `PreToolUse` 拦截工具调用会抢跑客户端内置的沙箱、权限缓存与自动审核（如 Codex `Approve for me`、Antigravity Sandbox/Auto），把无需人工介入的操作全部变成弹窗；而四个目标平台（Claude Code、Codex、ZCode、Antigravity）的 Hook 触发时机并不一致。
- **决定**：
  1. **原生自动审批优先，真正需要人工拍板才接管**：下线自有正则策略拦截器与 `node-pty` 屏幕识别，一律先让原客户端执行自身的自动审批和沙箱规则。
  2. **按上游真实能力边界分流传输层**：
     - **Claude Code / ZCode**：官方 `PermissionRequest` Hook 位于原生权限评估之后，直接通过轻量 Hook 长轮询接管人工审批。
     - **Codex**：官方 `PermissionRequest` Hook 在 `approvalsReviewer` 之前触发（`openai/codex#23465`），因此 Hook 只做会话活动与 Token 观测；人工审批通过托管 `codex app-server`（stdio JSON-RPC）接收自动审核之后的 `requestApproval` 事件。
     - **Antigravity**：官方无权限评估后的 `PermissionRequest` Hook，`PreToolUse` 返回 `allow` 仅用于交回原生权限系统；人工审批通过托管 `agy acp`（Agent Client Protocol stdio JSON-RPC）接收 `session/request_permission`。
  3. **上层收敛为单一看板与单一 Telegram 工作流**：`codex app-server` 与 `agy acp` 仅作为后台协议 Adapter，其会话状态、Token 用量、待审批和待答题必须归一化汇入同一个 `Bus`、`SessionCard`、`ApprovalList` 与 Telegram 推送流；不按协议拆出平行的底部聊天面板，也不演变为重型网页对话壳（仅在受管卡片抽屉内保留必要的恢复/续发入口）。
  4. **完整覆盖「批准类似请求 / 会话级授权」**：远程审批不只提供单次 Allow，须透传上游原生提供的范围原语——包括 Codex 的 `acceptForSession`、`proposedExecpolicyAmendment` → `acceptWithExecpolicyAmendment` 及 `session` 权限范围，Claude Code 的 `permission_suggestions` → `updatedPermissions`，以及 Antigravity ACP 的 `allow_once` / `allow_always`。
- **后果**：底层同时维护轻量 Hook 与受管 JSON-RPC 子进程两类适配器，但前端看板、快捷键、Token 面板与 Telegram 体验保持完全统一；待收敛改造项纳入 `docs/roadmap.md` 跟踪。

## 待定（后续版本评估）

| 问题 | 倾向 |
|---|---|
| 非阻塞 hook 是否改用 `curl` 上报 | 用延迟数据评估；只有 p95 明显超标时才做 |
| Codex Desktop / CLI 共享 `app-server` socket | 跟进上游 `--listen unix://` / Desktop 共享机制，验证安全后再接入活跃桌面会话 |
| npm 发布名与 CLI 命令 | `agentmast`（已定） |
| License | MIT（已定） |
