# AgentDeck PRD（v0.1）

> 状态：v1.1，2026-12-01（已根据审阅修订）。技术决策见 [decisions.md](./decisions.md)。

## 1. 一句话定位

**在一个本地网页里同时盯住多个 AI Coding Agent：卡住时手机上一键放行，并用实测数据展示上下文裁剪能省多少 Token。**

- 英文 tagline：*Mission control for your parallel coding agents — approve from your phone, see every token you save.*
- 参考项目：Hub（usehub.dev）的多会话管理 + Telegram 入口；Fewer 的上下文裁剪 / 按需预读。
- 差异化：**不做任务拆分和派发**（那是 Hub 的主战场），只做**观测、审批、量化**这一层。这样体量小，接入成本低，还能和 Hub、Fewer 叠加使用。

## 2. 项目目标

| 目标 | 衡量方式 |
|---|---|
| G1 GitHub 代表作 | README 首屏放 GIF，`npx agentdeck-local demo` 10 秒内看到效果；30 天 ≥ 300 star（参考值） |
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
| US-1 | 我开了 4 个 Claude Code 会话，想在一个页面上看到它们各自在干什么 | 状态变化 ≤ 1s 同步到看板；每张卡显示会话名、目录、当前动作、运行时长、累计 token；Claude Code 自己弹出的权限确认也能看到（显示为「等待终端确认」） |
| US-2 | Agent 要执行 `git push --force` 时，我希望它先停下来等我确认 | 命中策略的工具调用会被拦住，卡片变成 Waiting Approval，并标出风险等级；同一会话同时挂起多个审批时逐个处理，全部处理完才回到 Running |
| US-3 | 我不在电脑前，也想处理审批 | Telegram 收到审批卡片（第一条立即推送），点 Approve / Reject 后 ≤ 2s Agent 继续；卡片随即改写为已处理 |
| US-4 | 我不想简单通过或拒绝，想告诉它换个做法 | 点 Reply 并输入文字，Agent 收到这段文字作为反馈并改变做法 |
| US-5 | AgentDeck 挂了，不能把我的 Agent 卡死 | daemon 不在线、审批超时（默认 5 分钟）或会话被 Ctrl+C 结束时，挂起的审批被清理，Agent 退回原生权限确认，**不会自动放行** |
| US-6 | 我想知道裁剪上下文能省多少 | 同一任务的「全量 vs 裁剪」两组数据以进度条赛跑回放；主指标是费用（USD），副指标是上下文 token；标注 measured / simulated、省流百分比和复现命令 |
| US-7 | 我想 10 秒内体验一下 | `npx agentdeck-local demo` 不需要任何配置就能播放完整剧本 |
| US-8 | 我用 Codex 或别的 CLI | `agentdeck run -- codex` 能显示基本状态，并识别审批提示（beta） |

## 5. 功能范围

### v0.1 必做（P0）
- 多会话看板：Idle / Running / Waiting Approval / Waiting Terminal / Waiting Input / Done 六种状态，长时间没有事件的会话显示「失联」标记
- Claude Code Hooks 接入：一键安装 / 卸载，安装前备份原配置；hook 入口轻量，不拖慢工具调用
- 审批策略：按工具名、命令正则、路径 glob 匹配，分 low / medium / high 三级风险（定位是过滤器，不是安全边界）
- 审批通道：网页端 + Telegram（Approve / Reject / Reply）
- Token 面板：实时累计（四个分项）+ A/B 数据集赛跑回放，主指标为费用
- Demo 模式：内置 30 秒剧本，按 R 重播，网页内带一个模拟手机（Telegram 卡片样式）
- `agentdeck bench`：对固定任务跑 A/B（裁剪组用极简策略），产出 measured 数据集

### v0.1 可选（P1）
- PTY 包装器支持 Codex / 通用 CLI（beta）
- Telegram `/status` 命令列出会话

### 明确不做
- 不逆向、不修改官方客户端二进制
- 不做注册登录、多租户、计费、云托管
- 不做任务拆分和自动派发（不和 Hub 正面竞争）
- 不做自研裁剪算法的深度优化：v0.1 的裁剪组只用精简 `CLAUDE.md` + 禁止读取大目录，重点在**量化展示**；预取摘要放到 v0.2

### 推迟到 v0.2
- 会话结束后通过 Telegram 回复让 Agent 继续（Stop hook 等待）
- `agentdeck pause` / `resume`
- 预取相关文件摘要（裁剪策略增强）
- `PermissionRequest` 模式

## 6. 非功能需求

| 维度 | 要求 |
|---|---|
| 启动 | 只需 Node ≥ 20 和一条 `npx` 命令；没有数据库，也不需要编译原生模块（PTY 包装器除外，单独可选） |
| 性能 | 20 个会话同时在线时 UI 不卡；非阻塞 hook 额外延迟 p50 < 100ms、p95 < 150ms（Node 空进程启动约 40ms 是下限） |
| 安全 | 只绑定 127.0.0.1；HTTP 和 WS 都校验 Host 白名单；浏览器请求校验 Origin，hook / PTY 校验本地 Token；Telegram chat 白名单 + 有时效的配对码；审批 ID 一次性；威胁模型写明规则匹配不是安全边界 |
| 可靠 | 任何故障都退回原生流程；超时链路 300s < 590s < 600s 严格递增；配置写入前备份；`uninstall-hooks` 能完整还原 |
| 诚实 | 模拟数据必须标 simulated；标题数字用费用口径；省流百分比附复现命令和 Claude Code 版本 |
| 平台 | macOS / Linux 一等支持；Windows 尽量保证 demo 和 hooks 能用 |

## 7. 成功指标（发布后 30 天）

- GitHub：star ≥ 300，外部 issue / PR ≥ 5
- 视频：X 曝光 ≥ 2 万，即刻互动 ≥ 100
- 转化：≥ 3 个定制咨询

## 8. 风险

见 [architecture.md §8](./architecture.md#8-风险与对策)。
