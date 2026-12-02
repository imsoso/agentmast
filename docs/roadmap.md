# AgentMast 里程碑与验收

> v1.1（2026-12-01）：根据审阅修订。D2/D3 增加延迟、鉴权、超时链路的验收；D5 收窄裁剪组的范围并改用费用口径；Stop 等待、pause、预取摘要移到 v0.2。

每个里程碑都要**能跑**才算完成：验收标准都是可以直接执行的命令或可以观察到的现象。

## v0.1 MVP（第 1 周）

| 天 | 交付 | 验收标准 |
|---|---|---|
| **D1** 骨架 + Demo | npm workspaces 三个包；`types.ts` 对齐 [architecture.md §4](./architecture.md#4-领域模型)；状态机 + 单测；daemon（HTTP + WS，含 Host / Origin 校验）；Replay 引擎；看板首版（会话卡 + Token 赛跑 + 模拟手机） | ① `npm test` 覆盖状态机全部迁移，包括并发审批、session_end 清理、notify 分类 ② `npm run demo` 自动打开浏览器，30 秒剧本完整播完，按 R 能重播 ③ 网页上抢先点 Approve，剧本里对应的决定被正确跳过 |
| **D2** Claude Code 接入 | `install-hooks` / `uninstall-hooks`（绝对路径、先备份、可还原）；轻量的 `dist/hook.js`；`agentmast up` 实时模式；录 `fixtures/hooks` 真实样本 | ① 同时开 2 个真实 `claude` 会话，看板 ≤ 1s 反映状态，包括原生权限确认时显示 Waiting Terminal ② 卸载后 `settings.json` 和备份 diff 为空 ③ 非阻塞 hook 跑 50 次，额外延迟 p50 < 100ms、p95 < 150ms ④ daemon 不在线时 Claude Code 正常使用 ⑤ 每种 hook 事件都有快照测试 |
| **D3** 审批（网页端） | 策略引擎 + `policy test`；PreToolUse 阻塞审批（用 `node:http` 客户端）；Token 鉴权；超时链路校验 | ① 执行 `rm -rf ./tmp` 时卡片变为 Waiting Approval，Approve 后执行 ② Reject 后 Claude 换了方案；Reply「改用 trash 命令」后照做 ③ 审批中 kill 掉 daemon，Claude 退回原生提示 ④ **审批等待超过 5 分钟（集成测试可用缩短配置）：daemon 返回 204，hook 静默退出，Claude 退回原生提示，没有报错** ⑤ 审批中在终端 Ctrl+C 结束会话，挂起的审批被清理 ⑥ 恶意网页的 HTTP 请求和 WS 握手都被拒绝（伪造 Host / Origin、不带 Token 的 WS 各一个用例） ⑦ `policy.test.ts` 正反例各 ≥ 10 条，覆盖 `rm -fr`、`&& sudo` 等写法 |
| **D4** Telegram | 配对流程（5 分钟有效、最多错 5 次、只在 setup 期间接受）；审批卡片；Approve / Reject / Reply；首条立即发、之后编辑原消息合并；处理后改写消息；`/status` | ① 手机点击后 ≤ 2s 会话恢复 ② 非白名单账号点按钮无效 ③ 网页端先处理后，Telegram 卡片显示「已在 Web 处理」；超时和会话结束也会改写卡片 ④ 同一会话 10 秒内产生 2 个审批，合并在同一条消息里 ⑤ 断网 30 秒后恢复，bot 自动重连 |
| **D5** Token | transcript 增量解析（按 message id 去重，四个分项）；`agentmast bench`；卡片显示实时 token；赛跑面板读 measured 数据集 | ① 2 个基准任务 × 2 组（裁剪组只用精简 `CLAUDE.md` + 禁止读取大目录；本机装了 Fewer 就加一组）× 3 次，产出 `bench/results/*.json` ② 面板主指标显示 `cost_usd` 省流百分比，可以展开四个分项 ③ 实时 token 合计和 `ccusage` 等独立工具对同一 transcript 的统计误差 < 1% |
| **D6** PTY + 打磨 | `agentmast run -- codex`（beta，PTY 连接要带 Token）；UI 细节：Header 计数、Toast、失联标记、空状态、快捷键 | ① Codex 弹出审批提示时卡片变为 Waiting Approval，远程 Approve 后继续执行 ② 1920×1080 下 30 秒剧本一镜到底，没有布局跳动 |
| **D7** 发布 | README 中英双语（GIF、架构图、**威胁模型**、FAQ、CLI 总表）；npm 发布；录制视频 | ① 在干净的 Mac 和 Linux 上 `npx agentmast demo` 一次成功 ② 视频发布 ③ GitHub 仓库设好 topics 和社交预览图 |

**缓冲**：D6 的 PTY 包装器是 P1，进度落后时砍掉，不影响视频和核心卖点。

### 原生客户端验收

- [x] **ZCode Desktop 4.1.2**（2026-12-01）。在临时项目里信任项目 Hook 后，看板收到真实会话与 Bash 活动。创建空文件的请求进入等待审批，AgentMast 的网页接口批准后命令执行，文件落盘，会话回到等待输入。
- [x] **Antigravity CLI 1.5.15**（2026-12-01）。ACP 使用本机已登录的 CLI 配置启动会话，临时项目的 `read_file` 活动和空闲、运行、等待输入状态均进入看板。
- [ ] **真机 Telegram 验收**。用已配对的手机完成一次原生权限请求，并验证网页先处理时手机消息同步更新。

### 用量和额度待办

- [x] **Claude Code 和 Codex 会话 Token 自动统计**。从 Hook 指向的记录自动采集，卡片展示会话累计值和可用分项，区分未采集与实际为零。
- [ ] **ZCode 会话 Token 自动统计发布验收**。源码按 Hook 的会话 ID 只读查询 ZCode 本地 `model_usage`，需要系统提供 `sqlite3`。在目标系统验证不同模型的用量和缓存口径，确认数据库缺失或格式变化时保留未知状态。
- [ ] **Antigravity 会话 Token 自动统计**。核对可用的会话级统计来源和分项后接入。
- [x] **Live 模式导入对照数据**。用 `agentmast up --benchmark <dataset.json>` 加载 `TokenDataset`。`agentmast demo` 可查看模拟 Race。
- [ ] **自动生成基准数据**。实现 `agentmast bench` 或测量脚本，按下方基准方法生成实测数据集。
- [ ] **Coding Plan 额度可行性验证**。逐服务验证已登录用户是否能通过受支持的只读接口取得套餐剩余额度和重置时间。可读取时自动展示，缺少数据时显示「暂不可用」。先记录各服务的验证结果，再决定接入范围。

## GitHub 公开与推广待办

建议先完成 README、公开前检查和 Demo 素材，再确认仓库公开，最后更新对外链接并分发内容。

2026-12-02 已完成本地中英文 README、MIT 许可、npm 说明和关键词。npm 打包预检包含 CLI、看板、README 和许可文件。当前仍待确认 GitHub 历史提交邮箱的公开范围，并补 Demo 截图和社交预览图。

- [ ] **准备公开 GitHub 仓库 `imsoso/agentdeck`**。检查当前文件和 Git 历史是否含密钥、真实会话日志、私有配置或内部链接，确认公开素材的授权。核实 npm 声明的 MIT 许可并补根目录 `LICENSE`。经用户确认后切换可见性，用未登录访问验证仓库、README 和相关素材。
- [ ] **编写仓库根 README**。提供中英文入口、产品用途、Demo GIF 或截图、一键体验 `npx agentmast demo`、Node.js 20+ 要求、Live 模式的启动和 Hook 安装方式、Telegram 配对说明。用功能表列明各客户端支持的会话监控、远程审批和用量统计，并注明回原生界面处理的场景与 Demo 数据口径。链接架构、FAQ 和本地数据边界说明。
- [ ] **优化 GitHub 搜索关键词和仓库展示**。在仓库描述、Topics 和 README 首屏自然使用与实际功能相符的词，从 `coding-agents`、`claude-code`、`codex`、`remote-approval`、`telegram-bot`、`token-usage` 和 `dashboard` 中选择。补社交预览图，检查未登录时看到的仓库首页。
- [ ] **优化 npm 搜索关键词和包页面**。更新 `packages/cli/package.json` 的 `description` 和 `keywords`，评估 `coding-agents`、`agent-dashboard`、`remote-approval`、`telegram-bot`、`token-usage`、`zcode` 和 `antigravity`。准备 npm 包 README，用 `npm pack --dry-run --workspace packages/cli` 检查包内内容。GitHub 可公开访问后再填写指向它的 `repository`、`homepage` 和 `bugs`，随下一次发布验证包页面。
- [ ] **准备产品文章和演示素材**。围绕「并行跑多个编码 Agent 时，如何发现和处理被卡住的权限请求」写一篇实操稿，准备中文版和英文短稿，配 30 秒视频或 GIF。素材参考 [Demo 分镜](./demo-storyboard.md)，标明模拟数据，清理画面里的账号、私有路径和会话内容。
- [ ] **准备引流与反馈入口**。为即刻、X 和 Show HN 准备各自的标题、短文案和演示素材。统一体验入口为 `npx agentmast demo`，仓库公开后再加 GitHub 链接与 Issues 反馈入口。记录首周 GitHub 访问、npm 下载以及用户反馈，分发时间和渠道由用户确认。

GitHub 仓库描述草案：`Local dashboard for Claude Code, Codex, ZCode, and Antigravity sessions, with Telegram approvals and token usage.`

建议 Topics：`coding-agents`、`claude-code`、`codex`、`zcode`、`antigravity`、`remote-approval`、`telegram-bot`、`token-usage`、`dashboard`。

## v0.2 开源打磨（第 2–3 周）

| 项 | 验收标准 |
|---|---|
| CI | lint、typecheck、vitest、hook 契约快照、hook 延迟统计；PR 必须全绿才能合并 |
| Stop 后远程续命令 | 新增 `waiting_continue` 状态和 `POST /api/continuations` 长轮询接口；`stopWaitSec > 0` 时推送「会话完成」卡片，回复后用 `{"decision":"block","reason":…}` 让 Agent 继续；超时链路同样满足严格递增 |
| `agentmast pause` / `resume` | 暂停期间所有规则按 `pass` 处理，看板和 Telegram 都显示暂停状态 |
| `--mode permission-request` | 只在原生权限系统要弹确认时推送，复用用户已有的权限配置 |
| 裁剪策略增强 | UserPromptSubmit 时注入预取的相关文件摘要，作为 bench 的第三组对照 |
| 会话详情抽屉 | 最近 50 条事件 + diff 预览；PTY 会话用 xterm.js 只读回放 |
| Docker | `docker run -p 7788:7788 agentmast demo` 可用 |
| 通知降噪 | `low` 风险自动放行，每日汇总；按会话设置免打扰 |
| hook 极速通道（评估） | 非阻塞事件改用 `curl` 上报，对比延迟收益和 Windows 兼容成本 |
| 本地 Proxy 计量（可选） | 只适用于 API Key 模式，文档注明 |
| 社区 | CONTRIBUTING、Issue 模板、≥ 5 个 good-first-issue |

## 附录：Token 基准方法（`agentmast bench`）

| 项 | 约定 |
|---|---|
| 任务 | `bench/tasks/<id>/task.json`：prompt、目标仓库和 commit、校验命令。v0.1 准备 2 个任务：多文件 bug 修复、给一个模块补测试 |
| 运行方式 | `claude -p "<prompt>" --output-format json`，每次运行前 `git reset --hard` 到固定 commit；记录 Claude Code 版本和模型 |
| 对照组 | **A 全量**：默认配置 · **B 裁剪**：精简 `CLAUDE.md` + `permissions.deny` 禁止读取大目录（如 `node_modules`、`dist`、fixtures、日志）；**prompt 和 A 组完全一致** · **C Fewer**（可选，本机已安装时才跑） |
| 次数 | 每组 3 次，取中位数，记录最小值和最大值 |
| 正确性 | 每次运行后执行校验命令。不正确的运行单独标注，**不计入省流结果** |
| 主指标 | `cost_usd`：取 JSON 输出里的 `total_cost_usd` |
| 副指标 | `context_tokens` = input + cacheCreation + cacheRead + output，按 message id 去重后求和；明细里展示四个分项 |
| 采样 | 从 transcript 读每一轮的 usage，生成 `{t, cumulative}` 序列，供赛跑回放；费用序列按分项单价折算后，用总价校准 |
| 产出 | `bench/results/<task>-<date>.json`（符合 `TokenDataset` 结构，`meta` 里写明命令、commit、Claude Code 版本） |
| 额度条 | `limitBudget` 由用户配置，和 `metric` 同单位，界面上注明「示意额度」 |
