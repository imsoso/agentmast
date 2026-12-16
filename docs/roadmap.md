# AgentMast 里程碑与验收

> v1.2（2026-12-04）按 ADR-006 更新 MVP 审批验收，并补充四平台统一看板的后续验收。

每个里程碑都要**能跑**才算完成：验收标准都是可以直接执行的命令或可以观察到的现象。

## v0.1 MVP（第 1 周）

| 天 | 交付 | 验收标准 |
|---|---|---|
| **D1** 骨架 + Demo | npm workspaces 三个包；`types.ts` 对齐 [architecture.md §4](./architecture.md#4-领域模型)；状态机 + 单测；daemon（HTTP + WS，含 Host / Origin 校验）；Replay 引擎；看板首版（会话卡 + Token 赛跑 + 模拟手机） | ① `npm test` 覆盖状态机全部迁移，包括并发审批、session_end 清理、notify 分类 ② `npm run demo` 自动打开浏览器，30 秒剧本完整播完，按 R 能重播 ③ 网页上抢先点 Approve，剧本里对应的决定被正确跳过 |
| **D2** Claude Code 接入 | `install-hooks` / `uninstall-hooks`（绝对路径、先备份、可还原）；轻量的 `dist/hook.js`；`agentmast up` 实时模式；录 `fixtures/hooks` 真实样本 | ① 同时开 2 个真实 `claude` 会话，看板 ≤ 1s 反映状态，包括原生权限确认时显示 Waiting Terminal ② 卸载后 `settings.json` 和备份 diff 为空 ③ 非阻塞 hook 跑 50 次，额外延迟 p50 < 100ms、p95 < 150ms ④ daemon 不在线时 Claude Code 正常使用 ⑤ 每种 hook 事件都有快照测试 |
| **D3** 原生权限审批（网页端） | Claude Code `PermissionRequest` 长轮询、Hook Token 鉴权、网页 Host / Origin 校验 | ① 原生规则自动允许的操作直接执行，需要人工确认的请求进入 Waiting Approval ② 验证批准、拒绝和反馈 ③ daemon 断连、超时或没有可用渠道时，Hook 静默退出并交回原生审批 ④ 会话中断或结束时清理待办 ⑤ 拒绝非法 Host / Origin 及无有效 Token 的 Hook 请求 |
| **D4** Telegram | 配对流程（5 分钟有效、最多错 5 次、只在 setup 期间接受）；审批卡片；Approve / Reject / Reply；首条立即发、之后编辑原消息合并；处理后改写消息；`/status` | ① 手机点击后 ≤ 2s 会话恢复 ② 非白名单账号点按钮无效 ③ 网页端先处理后，Telegram 卡片显示「已在 Web 处理」；超时和会话结束也会改写卡片 ④ 同一会话 10 秒内产生 2 个审批，合并在同一条消息里 ⑤ 断网 30 秒后恢复，bot 自动重连 |
| **D5** Token | transcript 增量解析（按 message id 去重，四个分项）；`agentmast bench`；卡片显示实时 token；赛跑面板读 measured 数据集 | ① 2 个基准任务 × 2 组（裁剪组只用精简 `CLAUDE.md` + 禁止读取大目录；本机装了 Fewer 就加一组）× 3 次，产出 `bench/results/*.json` ② 面板主指标显示 `cost_usd` 省流百分比，可以展开四个分项 ③ 实时 token 合计和 `ccusage` 等独立工具对同一 transcript 的统计误差 < 1% |
| **D6** Codex 会话观测与看板打磨 | Codex Hooks 上报活动和用量，完善 Header 计数、Toast、失联标记、空状态与快捷键 | ① 普通 Codex 会话活动进入看板，权限决定交给原生客户端 ② 1920×1080 下 30 秒剧本完整播放，界面无布局跳动 ③ 受管 Codex 的人工审批按下方待办单独验收 |
| **D7** 发布 | README 中英双语（GIF、架构图、**威胁模型**、FAQ、CLI 总表）；npm 发布；录制视频 | ① 在干净的 Mac 和 Linux 上 `npx agentmast demo` 一次成功 ② 视频发布 ③ GitHub 仓库设好 topics 和社交预览图 |

### 原生客户端验收

- [x] **Codex Desktop Hook 信任**（2026-12-02）。安装后这次未看到审核提示。打开设置的 Hooks 页面，手动信任 AgentMast 后，真实会话卡和工具活动进入看板。安装命令和 README 都提示了桌面端入口。
- **Codex CLI 交互端未验证**。隔离环境的 `hooks/list` 已识别全新安装的 8 个 Hook。通过 `/hooks` 信任后上报真实会话的端到端流程未验证，本阶段暂缓。
- [x] **ZCode Desktop 4.1.2**（2026-12-01）。在临时项目里信任项目 Hook 后，看板收到真实会话与 Bash 活动。创建空文件的请求进入等待审批，AgentMast 的网页接口批准后命令执行，文件落盘，会话回到等待输入。
- [x] **Antigravity CLI 1.5.15**（2026-12-01）。ACP 使用本机已登录的 CLI 配置启动会话，临时项目的 `read_file` 活动和空闲、运行、等待输入状态均进入看板。
- [x] **真机 Telegram 审批**（2026-12-02）。网页通过真实 Codex 请求后，手机消息同步为 `Approved · via Web`。在 Telegram 卡片直接点 `Approve` 也通过验收。

### Bug 待办

- [ ] **未挂载独立 Codex Desktop 窗口的原生审批边界**（2026-12-03）。`PermissionRequest` Hook 先于原生审核运行，且未提供可在 turn 中切换的当前审核者。未经过共享 WS 桥接的独立窗口由原端审批；终端与可配置客户端统一走下方共享 `app-server` 桥接方案。
- [ ] **Claude Code 人工审批真实客户端验收**。已接入 `PermissionRequest` 到网页及符合条件的 Telegram 命令审批；提问和计划交互不走通用授权。检查原生权限规则、拒绝、无接收端回退和真实客户端并发决定，并验证手机端投递；同类授权见下方 `permission_suggestions` 透传待办。
- [ ] **Antigravity 独立桌面端与 CLI 的原生审批边界**。公开 Hook 位于权限策略之前，SDK `ask_user` 只适用于 SDK 管理的会话。支持 ACP 的编辑器通过下方 `agentmast acp-proxy` 接入远程审批，独立桌面端窗口保留无感 Hook 观测。

- [ ] **AgentMast 系统通知未弹出**（2026-12-03）。用户反馈审批或提问提醒不弹。现场只读检查：Live 看板已连接、应用内通知开关及 Chrome 站点权限已开启；macOS 的 Chrome 桌面通知已开启，但“工作”专注模式开启且未允许 Chrome，普通 Chrome 通知被静音；屏幕镜像或共享时系统也设置为关闭通知。源码已覆盖 `Needs input` 和原生权限提示，增加测试通知入口及浏览器投递错误反馈，并测试去重、关闭、点击定位和隐私。用户选择保持专注模式设置；看板测试通知入口会提示检查系统权限和专注模式。系统横幅仍待用户选择合适设置后验收。

- [x] **ZCode 切换旧对话**（2026-12-02）。用户在桌面端完成验收。切换只触发 `SessionStart` 时不会新增卡片，已跟踪会话的状态和用量继续保留。两个历史 ID 的隔离回放也验证了独立对话开始工作时分别建卡。
- [x] **Live 看板会话分组**。完成的会话立即移入默认折叠的 `Completed sessions`。未完成且连续 10 分钟无活动的会话移入 `Inactive sessions`，等待审批的会话保留在主列表。会话由当前 daemon 持有，重启时清空看板内存，刷新页面会读取当前快照。

### 四平台统一看板与同类授权改造待办

对应 [ADR-006](./decisions.md#adr-006-四平台审批架构原生自动审批优先按上游边界分工单看板收敛)、[ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起) 与 [架构收敛章节](./architecture.md#9-后续架构收敛与改造章节2026-12-04-实操纠偏基线)。目标是实现四平台「0 手动浏览器配对、0 填工作目录、0 输 Session ID、原客户端照常对话 + 单一看板与 Telegram 按需接管人工审批（含同类请求放行）」：

- [x] **P0-1｜先打通 `agentmast codex` 串联请求路径代理与三端双向仲裁闭环**。将 daemon 置于原生 TUI 的实际请求路径上（`codex --remote ws://127.0.0.1:<proxy-port>` ↔ `AgentMast Daemon 仲裁层` ↔ 后端 `codex app-server`），代理通道使用独立本机令牌鉴权；`agentmast codex [args...]` 自动继承当前项目目录 `pwd` 并兼容 Codex 原生 `resume` 选择器。活跃会话直接作为标准 `SessionCard` 汇入 `Bus`、`TokenRace`、`ApprovalList` 与统一 Telegram 推送流，保留按归属 ID 精确去重逻辑，确保未经过桥接的独立 Codex Desktop 会话仍能正常使用。**首轮硬性验收门禁**：① 在项目目录运行 `agentmast codex`，从原生 TUI 发起会话，在 Telegram 批准一条真实人工命令请求，终端继续运行且看板同步收尾；② 反过来从原生 TUI 批准一次真实请求，确认上游只收到一次有效答复，且看板待办关闭、Telegram 旧按钮随之失效；③ 实测断线回退与原生 `resume` 选择器；④ 同时验证未桥接的独立 Codex Desktop 会话正常共存。
  - 2026-12-04 实测：用户在原生 TUI 发起真实命令，Telegram 单次批准后终端继续、看板收尾；反向在终端批准后 Telegram 旧按钮失效。原生 `resume` 选择器和恢复成功；测试看板在审批等待中断开后，终端仍可批准并继续。独立 Codex Desktop 当前会话在测试期间持续可用。代理单次派发及竞争由自动化覆盖。代理会话现经 `Bus` 发布统一快照和状态更新，审批复用 `ApprovalList`，鉴权与单次仲裁继续由原有代理处理。

- [x] **P0-2｜同批下线网页建会话 / 恢复 / 聊天路由，切换为自动授予强制网页凭据**。在 **P0-1 闭环跑通的同一交付批次**，移除 `ManagedCodex.tsx` / `OperatorPairingDialog.tsx` 中的工作目录（`cwd`）新建输入、最近会话选择、线程 ID（`threadId`）Resume 确认框、网页发消息聊天框及手动 6 位码 `agentmast pair` 弹窗（同步移除对应服务端新建/恢复/聊天与手动配对路由）。**保留服务端强制操作者鉴权**：`Host / Origin` 校验浏览器来源，受控审批/问题正文读取与决定提交必须校验短时网页凭据（未持有效凭据仅返回脱敏状态），改由本机启动命令（`agentmast up` 及重开看板命令）自动签发一次性引导票据经 URL `#token=...` 换取短时网页凭据并清除地址栏（0 手动配对，且与 CLI 代理令牌隔离）。
  - 2026-12-04：旧路由和表单已移除；`agentmast up` / `agentmast open` 自动签发一次性票据，浏览器清除片段后换取 30 分钟凭据。隔离浏览器与回环集成测试覆盖自动授权、重放、过期、敏感内容脱敏及旧入口不可用。
- [x] **P0｜统一新审批确认卡片的字体和字号**。对照现有审批卡片统一字体、字号和视觉层级；在隔离真实看板中与原有审批并排核验，命令、完整工作目录及 local 环境可读。
- [x] **P1｜Codex 同类命令与会话级授权**。在已鉴权本地看板及已配对 Telegram 完整展示 `proposedExecpolicyAmendment` 的命令前缀及持久生效范围，经用户明确选择后提交 `acceptWithExecpolicyAmendment`。在上游允许且渠道完整展示上下文时，向 Telegram 开放 `acceptForSession`，并为 `item/permissions/requestApproval` 增加经验证的 `session` 权限范围。
  - 进行中：网页和 Telegram 可在完整展示原样前缀及跨会话持久范围后提交该决定；仅接受上游可用决定中完全一致、长度受限且可安全展示的前缀，并拒绝客户端改写。隔离 Codex home 的真实 app-server 实测规则写入后跨新会话生效，其他命令仍需审批；Telegram 按钮和并发仲裁已由自动化覆盖。上游曾报告可接受比原提议更宽的前缀：[Codex issue #58214](https://github.com/openai/codex/issues/58214)。已按上游原生语义开放 `acceptForSession`，区分当前命令和当前主机的会话范围。权限审批已加入单轮 / 会话范围选择及代理仲裁：隔离 Codex 0.173.0-alpha.4.1 实测会话授权使第二轮写入成功，单轮授权则不能；后续已改为能力协商与载荷结构门控。各范围的真实 Telegram / TUI 验收进度见下。
  - 自动化补充：`AGENTMAST_REAL_CODEX_TEST=1 npx vitest run src/codex/real-tui-telegram.test.ts`（在 `packages/cli` 运行）使用真实 TUI 和 app-server、临时 Codex home、合成模型与模拟 Telegram API，覆盖持久前缀和会话权限的消息、回调及终端继续；不覆盖真实 Telegram 网络投递或手机端按钮。
  - 2026-12-04 真实 Telegram / TUI 实测：用户确认持久前缀按钮出现并批准后终端继续；隔离目录中确认命令已执行且规则文件已创建。会话权限和命令 / 主机会话选项的真实 Telegram 验收仍待完成。
  - 2026-12-07 真实 Telegram / TUI 与授权看板实测：用户完成命令 / 会话权限确认及 Token 同步验证；期间一并修复了 Telegram 仅有单条待处理权限/提问时直接回复数字无需引用原消息，以及过滤 Codex `ephemeral: true` 内部标题线程造成的空卡片问题。
- [ ] **P1｜Claude Code（及 ZCode）原生「同类 / 会话级授权」透传**。在 `native-approval.ts` 与审批卡片中读取 Claude Code `PermissionRequest` stdin 提供的 `permission_suggestions`，在网页和 Telegram 提供对应的会话级 / 规则追加批准选项，选中后通过 `hookSpecificOutput.decision.updatedPermissions` 原样回传，减少切回原终端点选范围的操作；同步核查 ZCode `PermissionRequest` 是否提供同类授权字段并按能力对齐。
  - 2026-12-04：依据 [Claude Code Hooks](https://code.claude.com/docs/en/hooks#permissionrequest) 和 [ZCode Hooks](https://zcode.z.ai/en/docs/hooks)，两者均支持该输入与输出。现已识别有界且字段完整的规则、模式及目录建议，逐项展示原始 JSON、操作和生效位置；浏览器和 Telegram 只能选择上游提供的建议，Hook 会重新核对并原样回传，未知授权范围只能在原客户端选择。Telegram 仅在既有完整上下文和长度限制内提供选项。自动化覆盖两个平台的解析、原样回传、伪造和并发决定；本机已从官方源码构建 ZCode CLI 发行包 4.0.0 并接入 PATH，真实客户端与 Telegram 验收尚未完成。
  - ZCode 4.0.0（源码 `a4b4445`）核查：兼容层能输出 `permission_suggestions`，也接受 `updatedPermissions`，但当前 `runPermissionRequestHooks` 构造 Hook 输入时没有传入 `suggestedPermissionUpdates`；因此不能假定实际 Hook 会收到建议，也不能据此标记 ZCode 同类授权验收通过。
  - ZCode 隔离：默认用户配置仍按 `os.homedir()` 寻址，仅设置 `ZCODE_DATA_BASE_DIR` 不够。macOS 实测使用 Node 预加载映射临时主目录、干净进程环境、临时数据目录及沙箱拒绝真实配置和钥匙串，真实 CLI 的 `hooks trust review` 已读到临时用户配置。可设置 `AGENTMAST_REAL_ZCODE_TEST=1`、`AGENTMAST_REAL_ZCODE_NODE` 和 `AGENTMAST_REAL_ZCODE_CLI` 后在 `packages/cli` 运行 `npx vitest run src/adapters/real-zcode-isolation.test.ts`；此测试并非通用安全沙箱。
  - 同日补充：隔离真实 ZCode TUI 使用本地模拟模型触发 Bash，经过真实 AgentMast Hook、daemon 和认证看板 WebSocket，验证看板抢先批准后命令执行、原生终端抢先拒绝后命令不执行及旧看板审批失效；并通过真实 daemon 与 `installTelegramApprovals`（模拟 Telegram API）验证 Bash 批准消息与回调执行。捕获的真实 `PermissionRequest` 载荷没有 `permission_suggestions`；真实模型和真机 Telegram 仍待验收。运行上述测试前需先 `npm run build`。
  - 2026-12-07：ZCode 4.0.0 已通过真实模型 + 真机 Telegram 验收（Telegram 审批通过执行，终端先拒绝时同步收敛）；Claude Code 因本机无订阅暂缓真实终端验收。
- [x] **P1｜Antigravity 串联代理 `agentmast acp-proxy` 首期单次审批与并发仲裁**。面向支持 ACP 的编辑器实现串联中间人代理 `agentmast acp-proxy`（`IDE ↔ acp-proxy ↔ agy acp`），同步会话与 Token，保留原生沙箱与 Auto 策略先行，绝不在网页端做新建或加载会话表单。**首期验收**：IDE 与远程渠道（鉴权看板 / Telegram）并存时由代理层承担唯一仲裁，对同一 `session/request_permission` **只向 `agy acp` 回传一次原始 `optionId`**，完整覆盖单次允许/拒绝、取消及另一端的迟到重复答复。
  - 进行中：`agentmast acp-proxy [-- agy acp ...]` 已接入 stdio，转发原生协议，记录已确认的会话目录并同步基本会话状态；只对可完整展示上下文、目录和唯一单次选项的请求开放远程仲裁，其余交由 IDE。自动化覆盖 IDE / 远程抢先、取消、请求内容变化、重复回复及无接收端回退；隔离环境下真实 `agy acp` 初始化通过。Token 同步已接入：`acp-proxy` 按 `--gemini-dir` / `--app-data-dir` 或默认目录解析 UUID 会话的 `transcript.jsonl` 传给 `TranscriptUsage` 采集 `PLANNER_RESPONSE` 用量与回复摘录，并在子进程退出时冲刷事件队列补发 `session_end`（ACP `usage_update.used` 仅代表上下文窗口占用，不直接累加）。真实编辑器与 Telegram 权限验收仍待完成。
  - 2026-12-04：隔离问题已解决：`--gemini-dir` 指向临时绝对路径、`--app-data-dir` 使用相对目录名，配合合成 Gemini 密钥及本机模型端点，真实 `agy acp` 1.5.15 的初始化、认证、建会话和工具审批已跑通。真实载荷包含 `sessionUpdate` 和 `args`，代理仅在 `args` 与 `rawInput` 一致时接管。可用 `npm run build` 后在 `packages/cli` 运行 `AGENTMAST_REAL_AGY_TEST=1 npx vitest run src/acp/real-agy.test.ts`，覆盖模拟看板批准、模拟 IDE 抢先拒绝以及远程批准完成后的真实 Antigravity Token / 回复摘录同步；真实编辑器与 Telegram 验收仍待完成。
  - 同日补充：上述测试还连接真实 AgentMast daemon、认证后的看板 WebSocket 与 `installTelegramApprovals`（模拟 Telegram API），验证看板或 Telegram 抢先批准后命令执行与 Token / 回复摘录同步、模拟 IDE 抢先拒绝后命令不执行，以及旧看板审批返回失效提示。模型、IDE 客户端与 Telegram API 仍为测试替身，不能替代真实编辑器与真机 Telegram 验收。
  - 2026-12-07 真实模型实测：`Antigravity.app` 桌面端在有效 30 分钟操作者凭据下已验证 Hook 会话状态与 Token 同步正常；终端通过最小 ACP stdio 客户端驱动真实 `agentmast acp-proxy -- agy acp`，由真机 Telegram 批准后完成任务。真实第三方 GUI ACP 编辑器（如 Zed / VS Code ACP）待后续在有对应客户端时补充。
- [ ] **P2｜Antigravity `allow_always` 生效范围与扩展验收**。在 `acp-proxy` 首期单次审批与并发仲裁通过后，单独验证上游提供的 `allow_always` 选项在不同工具类型下的实际持久生效范围与取消行为，确认上下文完整展示后再向看板和 Telegram 开放。
  - 2026-12-07 隔离实测（`agy acp 1.5.15`）：`run_command`（默认与 `--sandbox`）仅返回 `allow_once`（`allow`）与 `reject_once`（`deny`），未提供 `allow_always`；默认配置下 `write_to_file`、`view_file`（含工作区外路径）与 `read_url_content` 未触发 `session/request_permission`；待批期间收到 `session/cancel` 时上游以 `stopReason: 'cancelled'` 正常结束且 `acp-proxy` 同步取消远程待办。因该版本未暴露可验证持久范围与撤销语义的 `allow_always`（且 ACP `allow_always` 无结构化作用域载荷），`parseAcpApproval` 继续保持不对看板与 Telegram 开放 `allow_always`；`AGENTMAST_REAL_AGY_TEST=1 npx vitest run src/acp/real-agy.test.ts` 5/5 通过。
- [ ] **P2｜Codex 托管网络规则修订**。单独验证 `proposedNetworkPolicyAmendments` 与 `applyNetworkPolicyAmendment`。完整展示网络目标、协议、规则作用域和允许或拒绝的实际效果。依据该请求提供的决定和规则选项提交，经验证后再开放到相应渠道。
  - 2026-12-04 核查：`codex app-server 0.173.0-alpha.4.1` 的 `generate-ts --experimental` 已确认 `proposedNetworkPolicyAmendments` 与 `{ applyNetworkPolicyAmendment: { network_policy_amendment: { host, action } } }` 结构，但 `review_domains` 属于系统级 `requirements.toml` 策略，隔离 `CODEX_HOME` 无法触发真实托管网络审批；在有受管网络环境验证实际生效前保持不向远端开放。
- [x] **P2｜放宽 Telegram 人工审批工具覆盖面**。对 `Edit`、`Write`、`Bash` 等请求，只有消息完整展示操作路径、命令、文件变更及适用的授权范围，并通过长度和安全预览校验后，才开放批准。摘要、截断或上下文缺失时只提示打开本地看板审阅。服务端校验回调来源和当前请求对应的完整展示记录。
  - 2026-12-04：`telegram/render.ts` 与 `telegram/bot.ts` 已为 Claude Code 与 ZCode 开放有界且完整展示的 `Read`、`Bash`、`Write`、`Edit`（含文件路径、命令/变更正文、标量参数与 `permissionSuggestions`，拒绝控制字符、截断、超长或未知结构），并在回调与回复提交时校验配对私聊、原消息 ID 与 `approvalPresentationHash`；自动化已验证各类放行、降级 web-only 及拒绝越权回调，真机 Telegram 投递随 P1 一并验收。
- [x] **P2｜按协议结构与能力放行 Codex 版本**。把 `codex/app-server.ts` 的固定 Alpha 版本正则改为基于协议载荷结构与已验证能力的门控，避免日常升级 Codex CLI 后审批与阻塞答题静默关闭或触发 `turn/interrupt`。
  - 2026-12-04：已将 `codex/app-server.ts`、`codex/proxy-command-arbitration.ts` 与 `codex/policy-comparison.ts` 的固定 Alpha 版本号判断改为实验能力协商（`experimentalApi: true` + 合法 `userAgent`）与载荷结构校验；新版本 Codex 不会再被版本正则静默降级或触发 `turn/interrupt`，未知或残缺字段继续由各解析器保守降级为仅拒绝或交回原生客户端。相关单测及完整构建、类型检查已通过。

### Codex app-server 协议细节与真机验收待办

在完成上方 P0-1（`agentmast codex` 串联仲裁闭环）与 P0-2（同批移除网页建会话/恢复表单、切换自动授予强制网页凭据）的基础上，继续验收以下协议边界（详细上下文规则见 [接入设计](./codex-app-server-design.md)）：

- [ ] **真实 Telegram 端到端验收**。用 `agentmast codex` 启动的真实终端会话与已配对的 Telegram 验证命令和文件审批、权限子集确认、非敏感答题、拒绝和超时；验证原终端 TUI / 网页 / Telegram 抢先处理、投递失败重试、断线恢复及过期消息。敏感问题只发无正文提醒，不记录答案或私有内容。
- [ ] **上线并验收投递重试修复**。构建包含 `ba28bd0` 的版本并重启 daemon 核验投递重试逻辑。
  - 2026-12-07 核对：`ba28bd0` 已合入当前分支（`telegram/managed-codex.ts` 与 `telegram.test.ts` 自动化覆盖），待重启本地全局 daemon 并结合真实 Telegram 网络异常完成线上验收。
- [ ] **Codex Desktop 共享 `app-server` 可行性跟进**。跟进上游 Codex Desktop 是否开放连接本机共享 `app-server`（如 `--listen ws://` / `unix://`）的官方配置项，验证安全后再将桌面端并入同一桥接通道；未支持前仅用 Hook 观测，不做网页手动 `thread/resume`。
- [ ] **目录授权及文件边界验证**。确认 `grantRoot` 是否实际生效、范围和取消行为，验证前继续拒绝；分别验证空文件、无末尾换行的新增 / 删除以及其他版本的新建、删除、移动，未验证前不开放批准。会话级授权也须单独验证。
  - 2026-12-07 核对（`codex-cli 0.174.0-alpha.17`）：`generate-ts --experimental` 仍将 `FileChangeRequestApprovalParams.grantRoot` 标为 `[UNSTABLE] ... (unclear if this is honored today)`，`parseFileApproval` 继续保守拒绝 `grantRoot`。`parseFileApproval` 已对普通 `update`（含 `\ No newline at end of file`）开放单次与会话级批准，对非空且以 `\n` 结尾的 `add`/`delete` 与完整 hunk 的 `move_path` 开放单次批准；空文件及无末尾换行的 `add`/`delete` 继续保守关闭。`AGENTMAST_REAL_CODEX_TEST=1 npx vitest run src/codex/real-tui-telegram.test.ts` 在 `0.174.0-alpha.17` 上 2/2 通过。
- [ ] **非阻塞结构化问题**。基于实际协议验证题目与 turn 的生命周期、答案关联、取消及隐私，再决定网页和 Telegram 能否支持；未知请求继续保守处理。
  - 2026-12-07 核对（`codex-cli 0.174.0-alpha.17`）：`ToolRequestUserInputParams` 仍使用 `isBlocking: boolean`（`autoResolutionMs` 已标 `@deprecated`），`parseCodexQuestions` 继续拒绝 `isBlocking !== true` 的非阻塞提问。
- [ ] **Codex 升级兼容性验收**。升级后复核版本门控、请求上下文、审批决定、上游收尾、敏感题目隐私和失败回退；未经验证的版本保持相应能力关闭。

### Agent 接入待办

- [x] **网页审批数字键快捷操作**。最近收到的待审批请求启用 `1` Approve、`2` Reject、`3` Reply、`4` 回原客户端，按钮前显示实色数字；其他请求数字弱化。多请求时最新请求排在最前；输入框、组合输入、重复按键和修饰键不触发。

- [ ] **在网页或 Telegram 回答 `Needs input`**（2026-12-03）。Claude Code 已接入网页表单和配对 Telegram 的文字回答，支持切回原客户端及不可用回退；已通过隔离 Hook 回放，待真实 Claude Code 和 Telegram 验收。Codex 的受管会话已支持经验证的阻塞式问题，已有 Desktop 会话仍需回原客户端；ZCode 和 Antigravity 目前仍需回原客户端回答；看板、桌面通知及配对 Telegram 已明确提示去向，提醒不含问答正文。先分别确认 Codex、Claude Code、ZCode 和 Antigravity 是否提供受支持的答复接口及其生命周期，再按可用能力实现并验证网页、Telegram 处理和原客户端回退；不得把审批反馈当作问题答案。 已查：Codex 的 [ACP 实现](https://github.com/agentclientprotocol/codex-acp/blob/main/docs/async-questions.md)通过其拥有的 app-server 在运行中使用 `turn/steer`、空闲时启动新轮，并发送结构化回答信封；本机当前没有共享 app-server 控制 socket，尚未证明能安全接入已有 Desktop 会话；[Claude Code Hook 文档](https://code.claude.com/docs/en/hooks)允许在 `PreToolUse` 通过 `updatedInput` 回答 `AskUserQuestion`，但需设计阻塞超时及原生回退；[ZCode Hook 文档](https://zcode.z.ai/en/docs/hooks)支持重写输入，尚未验证提问工具接受答案；其[普通问题默认五分钟后自动继续](https://zcode.z.ai/en/docs/safety-confirm)，不能套用 Claude 的等待规则；[Antigravity SDK](https://antigravity.google/docs/sdk/lifecycle)支持 SDK 会话交互回调，尚未证明能控制已有桌面会话。

- [ ] **接入 Grok**。先确认支持本地编码会话的客户端及其扩展接口。验证会话状态上报，再评估 Token 用量和权限请求的接入范围。
- [ ] **接入 OpenCode**。验证插件能否上报会话状态、Token 用量和权限请求。若支持远程处理权限请求，同时验证交回原生审批的流程。

### 用量和额度待办

- [x] **Claude Code 和 Codex 会话 Token 自动统计**。从 Hook 指向的记录自动采集，卡片展示会话累计值和可用分项，区分未采集与实际为零。
- [ ] **ZCode 会话 Token 自动统计发布验收**。源码按 Hook 的会话 ID 只读查询 ZCode 本地 `model_usage`，需要系统提供 `sqlite3`。在目标系统验证不同模型的用量和缓存口径，确认数据库缺失或格式变化时保留未知状态。
- [ ] **Antigravity 会话 Token 发布验收**。源码读会话 transcript 中已完成的模型步骤，按步骤汇总输入、输出和缓存读取。本机已验证会话初期用量暂无时，后续采集会自动补齐。待扩展目标系统和版本验收。
- [x] **Live 模式导入对照数据**。用 `agentmast up --benchmark <dataset.json>` 加载 `TokenDataset`。`agentmast demo` 可查看模拟 Race。
- [x] **Token Race 展示 Live 会话用量**。无基准数据集时，可切换按会话或按 Agent 显示已采集的 Token 和可用分项。有基准数据集时用原有对照视图。
- [ ] **自动生成基准数据**。实现 `agentmast bench` 或测量脚本，按下方基准方法生成实测数据集。
- [ ] **Coding Plan 额度可行性验证**。逐服务验证已登录用户是否能通过受支持的只读接口取得套餐剩余额度和重置时间。可读取时自动展示，缺少数据时显示「暂不可用」。先记录各服务的验证结果，再决定接入范围。

### 审批可读性与通道可达性待办（来自 2026-12 V2EX 反馈）

原则：AgentMast 是通知和确认通道，不是安全边界。以下项目只帮人看清，不替人判断，也不做基于规则的拦截。

- [ ] **审批卡片展示完整命令和目标路径**。网页和 Telegram 不截断命令；超出消息长度时给出完整内容入口。验收：长命令和多行脚本都能看到完整文本及工作目录。
- [ ] **高危动作醒目提示（只提示，不拦截）**。对删除目录、改服务等动作在审批卡上加警示标记。不改变放行或拒绝流程，不新增自动拒绝。验收：提示与否不影响请求是否进入审批，规则命中失败时仍按原流程等人确认。
- [ ] **远程通道可达性检查**。配对或启动时检测目标机器能否收到请求并回传审批结果，不可达时明确提示并回退原生审批。验收：断开通道后看板显示不可达状态。
- [ ] **部署建议文档**。在 README 的「Security boundary」基础上补最小权限账户、目录白名单和老 Windows 现场的接入说明。

## GitHub 公开与推广待办

- [x] **公开 GitHub 仓库 `imsoso/agentmast`**（2026-12-02）。完成 Git 历史和已有 PR 检查，补 MIT 许可。合入准备分支后切换可见性，用未登录请求验证仓库、中英文 README 和许可文件可访问。
- [ ] **编写仓库根 README**。提供中英文入口、产品用途、Demo GIF 或截图、一键体验 `npx agentmast demo`、Node.js 20+ 要求、Live 模式的启动和 Hook 安装方式、Telegram 配对说明。用功能表列明各客户端支持的会话监控、远程审批和用量统计，并注明回原生界面处理的场景与 Demo 数据口径。链接架构、FAQ 和本地数据边界说明。
  - 2026-12-07：已同步更新 [README.md](../README.md) 与 [README.zh-CN.md](./README.zh-CN.md) 的四平台能力矩阵与协议边界；Demo GIF / 截图待实测稳定后补充。
- [ ] **优化 GitHub 搜索关键词和仓库展示**。在仓库描述、Topics 和 README 首屏自然使用与实际功能相符的词，从 `coding-agents`、`claude-code`、`codex`、`remote-approval`、`telegram-bot`、`token-usage` 和 `dashboard` 中选择。补社交预览图，检查未登录时看到的仓库首页。
- [ ] **优化 npm 搜索关键词和包页面**。源码已更新包描述、关键词、README 和公开的 `repository`、`homepage`、`bugs` 链接。打包预检已验证 CLI、看板、README 和许可文件，待下一次发布后验收 npm 包页面。
- [ ] **准备产品文章和演示素材**。围绕「并行跑多个编码 Agent 时，如何发现和处理被卡住的权限请求」写一篇实操稿，准备中文版和英文短稿，配 30 秒视频或 GIF。素材参考 [Demo 分镜](./demo-storyboard.md)，标明模拟数据，清理画面里的账号、私有路径和会话内容。
- [ ] **准备引流与反馈入口**。为即刻、X 和 Show HN 准备各自的标题、短文案和演示素材。统一体验入口为 `npx agentmast demo`，仓库公开后再加 GitHub 链接与 Issues 反馈入口。记录首周 GitHub 访问、npm 下载以及用户反馈，分发时间和渠道由用户确认。

GitHub 仓库描述草案：`Local dashboard for Claude Code, Codex, ZCode, and Antigravity sessions, with Telegram approvals and token usage.`

建议 Topics：`coding-agents`、`claude-code`、`codex`、`zcode`、`antigravity`、`remote-approval`、`telegram-bot`、`token-usage`、`dashboard`。

## v0.2 开源打磨（第 2–3 周）

| 项 | 验收标准 |
|---|---|
| CI | lint、typecheck、vitest、hook 契约快照、hook 延迟统计；PR 必须全绿才能合并 |
| Stop 后远程续命令 | 新增 `waiting_continue` 状态和 `POST /api/continuations` 长轮询接口；`stopWaitSec > 0` 时推送「会话完成」卡片，回复后用 `{"decision":"block","reason":…}` 让 Agent 继续；超时链路同样满足严格递增 |
| `agentmast pause` / `resume` | 暂停期间所有远程审批与远程提问直接回退原客户端，看板和 Telegram 都显示暂停状态 |
| 裁剪策略增强 | UserPromptSubmit 时注入预取的相关文件摘要，作为 bench 的第三组对照 |
| 会话详情抽屉 | 最近 50 条事件 + 审批上下文 / diff 只读预览 |
| Docker | 已添加仅运行 Demo 的镜像、容器监听配置与使用说明；仍需在可用 Docker 的环境构建镜像并验证 `docker run -p 7788:7788 agentmast demo`。 |
| 浏览器审批通知 | 已实现。用户在 Live 看板开启并授予权限后，待审批请求和 `Needs input` 会触发系统通知。审批按 ID 去重；提问按会话和数量变化去重，回答后或闲置时关闭。点击定位对应审批或会话，通知只展示 Agent 和项目名。 |
| 审批通道回退 | Live 模式下，只有看板已连接或 Telegram 能交付审批按钮时才继续远程审批。最后一个看板断开时给刷新留 3 秒，仍无可用通道就交回原生审批。 |
| 通知降噪 | 按会话设置免打扰和通知汇总；需要人工决定的请求继续按渠道可用性处理 |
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
