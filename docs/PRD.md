# AgentMast PRD（v0.1）

> 状态：v1.2，2026-12-04（对齐四平台「原生自动审批优先 + 真正需要人工审批才接管 + 同类授权覆盖 + 单看板合流」架构口径；早期 `PreToolUse` 自有正则策略与 `node-pty` 已下线）。技术决策见 [decisions.md](./decisions.md)。

## 1. 一句话定位

**在一个本地看板和 Telegram 里统一接管 4 个平台（Claude Code、Codex、ZCode、Antigravity）的编码工作流：优先放行各端原生自动审批，真正需要人工拍板时才远程接管（覆盖单次、会话级与同类请求放行），并量化会话 Token 消耗。**

- 英文 tagline：*Mission control for your parallel coding agents — approve from your phone, see every token you save.*
- 参考项目：Hub（usehub.dev）的多会话管理 + Telegram 入口；Fewer 的上下文裁剪 / 按需预读。
- 差异化：**不做任务拆分和派发**，也不演变为重型网页聊天客户端，只做**观测、按需人工审批接管、量化**这一层。不自建拦截规则抢跑客户端自身的沙箱与自动审核（如 Codex `Approve for me`、Antigravity Auto/Sandbox）。

## 2. 项目目标

| 目标 | 衡量方式 |
|---|---|
| G1 GitHub 代表作 | README 首屏放 GIF，`npx agentmast demo` 10 秒内看到效果；30 天 ≥ 300 star（参考值） |
| G2 30 秒演示视频 | X 和即刻各发一条；没看过项目的人看一遍，能复述出 3 个卖点 |
| G3 证明工程交付能力 | 覆盖 Agent 编排、CLI/Hook、本地服务、实时看板、Telegram Bot 五个关键词，每个都有能跑的代码 |
| G4 承接定制单 | README 和视频片尾有联系方式；仓库里的架构文档可以直接当方案样例给客户看 |

## 3. 目标用户

1. **同时开 2 个以上 Claude Code / Codex 的独立开发者**：终端标签太多，不知道哪个在等自己。
2. **离开电脑时 Agent 还在跑的人**：通勤、开会、吃饭时 Agent 卡在一个确认上，空等几十分钟。
3. **订阅额度焦虑的人**：经常撞上 5 小时限额，想知道上下文裁剪到底能省多少。
4. **潜在客户（技术负责人）**：看到 demo 后想要定制化的 Agent 自动化方案。

## 4. 用户故事与验收

| ID | 用户故事 | 验收标准 |
|---|---|---|
| US-1 | 我同时开了 Claude Code、Codex、ZCode、Antigravity 多个会话，想在一个页面看到它们各自在干什么 | 状态变化 ≤ 1s 同步到同一看板；每张卡显示会话名、目录、当前动作、运行时长、累计 token；仅能在原端处理的提示也明确标出去向 |
| US-2 | 我希望平时先走各客户端原生的自动审批（如 Codex `Approve for me`、沙箱白名单），只有真正需要我拍板时才拦下来，且支持「允许本会话 / 类似的所有请求」 | 原生规则先行，人工审批时卡片变成 Waiting Approval，同一会话可以逐个处理多个请求。已验证的会话级或同类规则选项由上游提供，渠道完整展示操作及授权范围后可选用。 |
| US-3 | 我不在电脑前，也想处理审批 | Telegram 立即推送首条可操作审批，批准后 ≤ 2s Agent 继续，卡片随审批状态更新。渠道只能提供摘要时，引导用户打开已鉴权的本地看板审阅。 |
| US-4 | 我不想简单通过或拒绝，想告诉它换个做法 | 点 Reply 并输入文字（对支持的 Hook 通道），Agent 收到这段文字作为反馈并改变做法 |
| US-5 | AgentMast 挂了，不能把我的 Agent 卡死 | daemon 不在线、审批超时、没有可用渠道或会话结束时清理挂起的审批。Hook 审批默认 5 分钟并交回原生流程，受管会话按协议取消、拒绝或安全中断。 |
| US-6 | 我想知道各会话实时用了多少 Token，以及裁剪上下文能省多少 | 卡片实时累计四个 Token 分项；Token Race 支持实时按会话/按 Agent 汇总，或加载「全量 vs 裁剪」数据集以费用（USD）为主指标回放对比 |
| US-7 | 我想 10 秒内体验一下 | `npx agentmast demo` 不需要任何配置就能播放完整剧本 |
| US-8 | 我同时使用 4 个平台，不想在多个管理界面之间来回切 | Claude Code / ZCode 通过 `PermissionRequest` Hook、Codex 通过 `codex app-server`、Antigravity 通过 `agy acp`（结合观测 Hook）统一汇入同一张看板与同一个 Telegram 机器人 |

## 5. 功能范围

### 核心能力（已落地与收敛中）
- 四平台统一看板：Idle / Running / Waiting Approval / Waiting Terminal / Waiting Input / Turn Done / Done 状态，支持已完成与闲置折叠、长时间无事件显示「失联」标记
- 轻量 Hooks 一键安装 / 卸载（`--codex` / `--zcode` / `--antigravity`，默认 Claude Code）：安装前备份原配置；`dist/hook.js` 独立轻量入口，不拖慢日常工具调用
- **原生优先、零摩擦挂载的按需审批接管**（0 手动浏览器配对、0 填工作目录、0 输 Session ID）：
  - Claude Code、ZCode：终端或桌面端照常使用，通过原生 `PermissionRequest` Hook 无感接管人工审批
  - Codex：通过本机回环共享 `codex app-server --listen ws://` + 透明终端入口（`agentmast codex` 继承当前目录启动原生 TUI）旁路接管自动审核后的人工审批与阻塞提问；未挂载的独立桌面窗口保留 Hook 观测
  - Antigravity：面向支持 ACP 的编辑器提供透明 `agentmast acp-proxy`（包装 `agy acp`）旁路接管 `session/request_permission`；独立桌面端与 CLI 保留 Hook 观测
- 审批与问答使用本地网页及已配对 Telegram，适用的网页审批支持 `1/2/3/4` 数字快捷键。会话级和同类规则授权按平台和渠道分别验收。 [路线图](./roadmap.md#四平台统一看板与同类授权改造待办)
- Token 面板：实时采集（Claude / Codex / Antigravity transcript 与 ZCode 本地库）+ Live/Demo 数据集赛跑对比
- Demo 模式：内置 30 秒剧本，按 R 重播，网页内带模拟手机预览

### 明确不做
- 不逆向、不修改官方客户端二进制
- 不自建 `PreToolUse` 正则拦截策略去覆盖或抢跑客户端原生自动审批
- **不在网页端做手动配对码（`agentmast pair`）、手动输入 `cwd` 新建会话、手动输入/勾选恢复 `threadId` 或网页聊天输入框**（会话一律在用户原本的终端 / IDE 中发起）
- 不做注册登录、多租户、计费、云托管
- 不做多 Agent 任务拆分派发
- 不做自研裁剪算法的深度优化：基准组重点在**量化展示**

### 推迟到后续版本
- 会话结束后通过 Telegram 回复让 Agent 继续（Stop hook 等待）
- `agentmast pause` / `resume` 临时停用远程接管
- 预取相关文件摘要（裁剪策略增强）

## 6. 非功能需求

| 维度 | 要求 |
|---|---|
| 启动 | 只需 Node ≥ 20 和一条 `npx` 命令；核心运行不依赖编译原生 C++ 模块 |
| 性能 | 20 个会话同时在线时 UI 不卡；非阻塞 hook 额外延迟 p50 < 100ms、p95 < 150ms（Node 空进程启动约 40ms 是下限） |
| 安全 | 只绑定 127.0.0.1；HTTP 和 WS 校验 Host 白名单；浏览器校验 Origin 且受控审批正文与决定强制校验本机启动命令自动授予的短时网页凭据（0 手动配对）；Hook 与 CLI 代理通道分别校验独立本地令牌；Telegram 校验私聊白名单 + 有时效配对码；审批上下文完整性校验，超时绝不自动放行 |
| 可靠 | Hook 审批超时链路保持 300s < 590s < 600s，故障时交回原生流程。受管请求由适配器安全收尾。写入前备份 Hook 配置，`uninstall-hooks` 能完整还原。 |
| 诚实 | 模拟数据必须标 simulated；标题数字用费用口径；省流百分比附复现命令和 Claude Code 版本 |
| 平台 | macOS / Linux 一等支持；Windows 尽量保证 demo 和 hooks 能用 |

## 7. 成功指标（发布后 30 天）

- GitHub：star ≥ 300，外部 issue / PR ≥ 5
- 视频：X 曝光 ≥ 2 万，即刻互动 ≥ 100
- 转化：≥ 3 个定制咨询

## 8. 风险

见 [architecture.md §8](./architecture.md#8-风险与对策)。
