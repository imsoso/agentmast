# 技术决策记录（ADR）

2026-12-01 全部采纳推荐方案。

## ADR-001 监听机制：Claude Code 用 Hook，其他 CLI 用 PTY 兜底

- **状态**：已采纳
- **背景**：要感知多个 Agent 的状态，并在关键操作前拦截和远程放行；前提是不逆向、不改二进制。
- **决定**：Claude Code 走官方 Hooks。PreToolUse 可以阻塞，并返回 allow / deny 和理由，Reply 也借这个通道实现。Codex 和通用 CLI 用 `node-pty` 包装器 + 屏幕正则识别，标 beta。
- **被否方案**：
  - 全部用 PTY：TUI 文案一改就失效，录 demo 时容易翻车。
  - 抓 tmux 屏幕：延迟高，按键注入不可靠。
- **后果**：Claude Code 的体验最好；Codex 的支持弱一档，在 README 里如实说明。需要维护一套 hook 契约测试。

## ADR-002 Token 数据：实测 A/B 数据集 + 回放

- **状态**：已采纳
- **决定**：`agentdeck bench` 在固定任务上分别跑「全量」「裁剪」两组（本机装了 Fewer 时加一组），记录真实 usage 后供面板回放。v0.1 的裁剪组**只用精简 `CLAUDE.md` + `permissions.deny` 禁止读取大目录**，prompt 和全量组完全一致；预取摘要放到 v0.2。实时会话的 token 从 transcript 读取。统计口径见 ADR-004。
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
- **后果**：启动只需要 Node；PTY 包装器依赖原生模块，作为可选依赖单独安装，不影响 `npx agentdeck-local demo`。`hook` 子命令打包成独立的轻量入口（只用 Node 内置模块），不受其他依赖拖累。

## ADR-004 Token 统计口径：费用为主，上下文 token 为辅

- **状态**：已采纳（2026-12-01，根据审阅新增）
- **背景**：transcript 里有四个 usage 分项，其中 `cache_read` 的单价只有普通输入的约 1/10。如果把四项按 1:1 加总作为标题数字，会被质疑「注水」。另外，流式输出会让同一条 message 的 usage 重复出现。
- **决定**：
  - 主指标 `cost_usd`：bench 取 `claude -p --output-format json` 的 `total_cost_usd`；实时会话按公开单价估算，并标注「估算」。
  - 副指标 `context_tokens` = input + cacheCreation + cacheRead + output，明细里展示四个分项。
  - 解析 transcript 时按 `message.id`（加上 `requestId`）去重。
- **被否方案**：只报总 token（会注水）；只报 input token（忽略了缓存和输出，不完整）。
- **后果**：标题数字可能比「−86%」这类宣传数字低，但站得住。视频和 README 都以费用口径为准，token 口径一并公开。

## ADR-005 安全模型：三层校验 + 规则不是安全边界

- **状态**：已采纳（2026-12-01，根据审阅新增）
- **决定**：
  - 所有 HTTP 和 WS 请求校验 Host 白名单，防 DNS rebinding。
  - 浏览器请求校验 Origin；hook 和 PTY 校验本地 Token；WS 握手两者必须满足其一。
  - Telegram 配对码 5 分钟有效、最多错 5 次。
  - 威胁模型明确：规则匹配只是减少漏看的过滤器，不是沙箱。
- **后果**：D1 和 D3 多出约半天的鉴权工作和测试用例；换来「远程放行危险命令」这个卖点经得起安全圈的追问。

## 待定（v0.2 再决定）

| 问题 | 倾向 |
|---|---|
| 是否把 PermissionRequest 作为默认模式 | 先作为可选项，收集用户反馈后再决定 |
| 非阻塞 hook 是否改用 `curl` 上报 | 用 v0.1 的延迟数据评估；只有 p95 明显超标时才做 |
| 项目最终命名（npm 和 GitHub 是否可用） | 发布前确认；备选 AgentDeck / agentdeck-cli / deckhand |
| License | MIT |
