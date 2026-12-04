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
- **后果**：启动只需要 Node。`hook` 子命令打包为仅依赖 Node 内置模块的独立入口。

## ADR-004 Token 统计口径：费用为主，上下文 token 为辅

- **状态**：已采纳（2026-12-01，根据审阅新增）
- **背景**：transcript 里有四个 usage 分项，其中 `cache_read` 的单价只有普通输入的约 1/10。如果把四项按 1:1 加总作为标题数字，会被质疑「注水」。另外，流式输出会让同一条 message 的 usage 重复出现。
- **决定**：
  - 主指标 `cost_usd`：bench 取 `claude -p --output-format json` 的 `total_cost_usd`；实时会话按公开单价估算，并标注「估算」。
  - 副指标 `context_tokens` = input + cacheCreation + cacheRead + output，明细里展示四个分项。
  - 解析 transcript 时按 `message.id`（加上 `requestId`）去重。
- **被否方案**：只报总 token（会注水）；只报 input token（忽略了缓存和输出，不完整）。
- **后果**：标题数字可能比「−86%」这类宣传数字低，但站得住。视频和 README 都以费用口径为准，token 口径一并公开。

## ADR-005 安全模型：三通道隔离鉴权 + 本机启动自动授予网页凭据

- **状态**：已采纳（2026-12-01，2026-12-04 随 ADR-007 升级为启动命令自动授予短时网页凭据）
- **决定**：
  - 所有 HTTP 和 WS 请求校验 Host 白名单，防 DNS rebinding；浏览器请求校验本地 Origin（`http://127.0.0.1:<port>` / `localhost:<port>`）。
  - **服务端凭据强制必选且三通道隔离**：
    1. **网页受控通道**：`Host / Origin` 仅校验浏览器来源，受控审批/问题正文读取与决定提交**必须通过服务端短时网页凭据校验**（不可降级为可选）。凭据由本机启动命令（`agentmast up` 及重新打开面板命令）自动签发一次性引导票据经 URL fragment（`#token=...`）换取并清除地址栏，实现**「0 手动敲码配对 + 保留完整操作者鉴权」**；支持随时吊销或轮换。
    2. **Hook 通道**：校验 `~/.agentdeck/token`（0600）。
    3. **CLI 串联代理通道**：`agentmast codex` 连向 daemon 本地代理端口以及 daemon 对接后端 `app-server` 使用独立的本机代理令牌（如 `--remote-auth-token-env`），与浏览器网页凭据严格隔离。
  - Telegram 配对码 5 分钟有效、最多错 5 次；仅接受已配对私聊及原消息回调。
  - 批准前，渠道须完整展示操作及授权范围，daemon 校验该展示记录与当前请求。Telegram 的摘要卡片仅引导用户打开已鉴权的本地看板。超时或断连按原生权限流程或桥接协议规则安全收尾。

## ADR-006 四平台审批架构：原生自动审批优先、按上游边界分工、单看板收敛

- **状态**：已采纳（2026-12-04，交互形态由 ADR-007 进一步收紧）
- **背景**：最初用 `PreToolUse` 拦截工具调用会抢跑客户端内置的沙箱、权限缓存与自动审核（如 Codex `Approve for me`、Antigravity Sandbox/Auto），把无需人工介入的操作全部变成弹窗；而四个目标平台（Claude Code、Codex、ZCode、Antigravity）的 Hook 触发时机并不一致。
- **决定**：
  1. **原生自动审批优先，真正需要人工拍板才接管**：下线自有正则策略拦截器与 `node-pty` 屏幕识别，一律先让原客户端执行自身的自动审批和沙箱规则。
  2. **按上游真实能力边界分流传输层**：
     - **Claude Code / ZCode**：官方 `PermissionRequest` Hook 位于原生权限评估之后，直接通过轻量 Hook 长轮询接管人工审批。
     - **Codex**：官方 `PermissionRequest` Hook 在 `approvalsReviewer` 之前触发（`openai/codex#23465`），Hook 仅作未挂载独立会话的兜底观测；完整远程审批走本机共享 `codex app-server --listen ws://` 桥接（见 ADR-007）。
     - **Antigravity**：`PreToolUse` 返回 `allow` 委托原生策略；远程审批通过透明 `agentmast acp-proxy` 包装 `agy acp` 接收 `session/request_permission`（见 ADR-007）。
  3. **上层收敛为单一看板与单一 Telegram 工作流**：协议桥接层仅作为后台 Adapter，其会话状态、Token 用量、待审批和待答题全部归一化汇入同一个 `Bus`、`SessionCard`、`ApprovalList` 与 Telegram 推送流。
  4. **完整覆盖「批准类似请求 / 会话级授权」**：远程审批不只提供单次 Allow，须透传上游原生提供的范围原语——包括 Codex 的 `acceptForSession`、`proposedExecpolicyAmendment` → `acceptWithExecpolicyAmendment` 及 `session` 权限范围，Claude Code 的 `permission_suggestions` → `updatedPermissions`，以及 Antigravity ACP 的 `allow_once` / `allow_always`。
- **后果**：底层维护轻量 Hook 与透明协议桥接两类适配器，但前端看板、快捷键、Token 面板与 Telegram 体验完全统一。

## ADR-007 零摩擦接入铁律：废除网页建会话、输 ID 恢复与手动配对，统一由原客户端发起

- **状态**：已采纳（2026-12-04 实操审阅新增）
- **背景**：实操验证表明，无论放在底部面板还是塞进 `SessionCard`，基于 `codex app-server --stdio` 独占子进程的网页受管模式都迫使用户经历「终端敲 `agentmast pair` 6 位码 → 网页手填 `cwd` 绝对路径新建会话，或先停掉原客户端再找 `threadId` 勾选确认框 Resume → 在网页小输入框里打字对话」，完全破坏了日常终端/IDE 工作流，实际不可用。
- **决定**：
  1. **在串联代理闭环验证通过后，同一交付批次移除网页端「填目录新建会话」「选/输 Session ID 恢复会话」「勾选已停用其他客户端确认框」「网页发消息聊天框」以及手动 `agentmast pair` 配对弹窗**：看板严格只展示自动发现的活跃会话，并提供审批决定与阻塞问题作答。
  2. **Codex 采用位于原生 TUI 实际请求路径上的串联 JSON-RPC 代理**：daemon 不做旁观订阅者，而是处于 `原生 Codex TUI（codex --remote ws://127.0.0.1:<proxy-port>）↔ AgentMast Daemon 仲裁代理 ↔ 后端 codex app-server` 的实际请求路径上；`agentmast codex` 自动继承当前终端 `pwd`（并支持 Codex 原生 `resume` 选择器）以独立代理令牌接入 daemon。对同一审批请求 ID，daemon 执行**单次原子占位仲裁**——终端 TUI、鉴权看板或 Telegram 任一端率先给出合法答复时，daemon 仅向上游转发唯一一次答复，其余端按终态或 `serverRequest/resolved` 同步关闭待办并使旧按钮失效。先用单条真实命令审批验证双向抢先闭环、断线回退与原生 `resume`，再拆除旧网页入口。
  3. **Antigravity 采用串联单次仲裁的 `agentmast acp-proxy`**：在 `ACP 编辑器 ↔ agentmast acp-proxy ↔ agy acp` 路径上由代理层承担唯一仲裁，IDE 与远程渠道（看板 / Telegram）并存时对同一 `session/request_permission` **只向 `agy acp` 回传一次原始 `optionId`**，妥善处理取消与另一端的迟到重复答复；首期先验收单次决定与双端并发仲裁，`allow_always` 的实际生效范围单独验收；绝不在网页做新建或加载 Antigravity 会话的表单。
  4. **未挂载独立桌面端的诚实边界**：对内部私自启动封闭子进程的独立 Codex Desktop / Antigravity 2.0 桌面端窗口，若未经过透明桥接，仅通过轻量 Hook 无感展示卡片状态、Token 与「回原窗口处理」提示，绝不诱导用户关闭桌面端去网页手动搬运会话。
- **后果**：四个平台在用户侧统一收敛为「0 手动配对、0 填目录、0 输 Session ID、不在网页聊代码」的纯粹看板 + 手机遥控器体验。

## 待定（后续版本评估）

| 问题 | 倾向 |
|---|---|
| 非阻塞 hook 是否改用 `curl` 上报 | 用延迟数据评估；只有 p95 明显超标时才做 |
| Codex Desktop / CLI 共享 `app-server` socket | 跟进上游 `--listen unix://` / Desktop 共享机制，验证安全后再接入活跃桌面会话 |
| npm 发布名与 CLI 命令 | `agentmast`（已定） |
| License | MIT（已定） |
