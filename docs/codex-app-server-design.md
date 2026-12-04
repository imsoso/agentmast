# Codex App Server 接入设计

设计已评审，正在分阶段实现。用户已明确要求使用当前 Codex 存储，不再使用隔离环境。daemon 通过鉴权的网页通道新建和恢复线程、发送文本并处理部分命令审批，沿用 Codex 当前配置。已支持经验证版本的阻塞式结构化答题、具有完整 diff 的普通文件更新的单次与会话级审批，以及简单权限请求的逐项选择和本轮授权；新建、删除和移动仅在 0.173.0-alpha.4.1 开放单次批准；目录授权和非阻塞答题尚未开放批准。权限请求只支持明确的绝对路径和网络访问，无法完整识别的规则只能拒绝；不会修改用户配置以启用该实验功能。当前 Codex 0.173.0-alpha.4.1 已实测权限请求、阻塞式选择题和文件更新审批，包括单次拒绝、允许及会话级授权范围；新建、删除和移动已验证单次拒绝和允许。恢复前须确保其他客户端未使用同一线程；跨进程活跃状态尚无法可靠验证。其余鉴权和审批收尾要求继续适用。目标是沿用 Codex 的有效权限策略，让 AgentMast 管理的会话支持网页和 Telegram 审批、会话授权及结构化答题。

网页可按需列出最近 25 条非归档线程，选择后填入恢复入口。列表仅提供发现能力；其状态不证明其他客户端已经停止使用，恢复前仍须由操作者确认。

## 首期范围

现有 daemon 按需启动独立的 `codex app-server`，通过子进程 stdio 通信。受控会话、网页审批以及 Telegram 命令审批、完整展示的文件变更单次审批、权限子集本轮授权和非敏感阻塞问题已接入，按对应渠道独立验收。Desktop 双端共享与附加活跃 turn 单列验证。

网页控制已开放部分受管会话能力；鉴权、上游请求收尾和完整审阅上下文仍须按请求类型验证。跨进程写入隔离尚无法保证。

## 现状和边界

当前 AgentMast daemon 已维护 Web / Telegram 连接、会话状态和内存中的审批及问题；外部客户端通过 Hook 上报。Codex `PermissionRequest` Hook 在原生审核前运行，且不提供可靠的当前审核者，故当前实现将审批交还 Codex。通过它恢复远程审批会重新遇到自动审核被提前接管的问题。

[Codex App Server 协议](https://learn.chatgpt.com/docs/app-server)支持线程、turn、服务端发起的审批请求和客户端答复。协议还提供线程恢复；恢复已保存 thread 与附加另一 App Server 的活跃 turn 是不同操作。权限及可用选项要以运行版本的协议和实际消息为准。

### 线程归属

daemon 使用当前 Codex home，新建线程并按 ID 恢复已保存线程。恢复前的 `thread/read` 无法证明其他进程空闲，也不能防止检查后的竞争。操作者须先停止其他客户端使用该线程，并在每次恢复前针对所选线程明确确认；确认是操作者声明，不是跨进程空闲检测。活跃 Desktop turn 的附加与接管尚未支持。当前实现不使用独立存储、线程归属登记或跨进程写入锁。 在 0.173.0-alpha.4.1 的合成会话实验中，持有线程的 app-server 在文件审批等待时报告 `active` 和 `waitingOnApproval`，另一个独立 app-server 对相同线程的 `thread/read` 报告 `notLoaded`；拒绝审批后临时文件未创建。因此 `notLoaded` 不能作为跨进程空闲证明。

## 架构与数据流

```mermaid
flowchart LR
  Web[网页] --> Daemon[AgentMast daemon]
  TG[Telegram] --> Daemon
  Daemon --> Manager[Codex 会话管理器]
  Manager <-->|JSON-RPC / stdio| Server[独立 Codex App Server 子进程]
  Hook[已有客户端 Hook] --> Daemon
  Desktop[现有 Codex Desktop] --> Hook
```

管理器负责子进程生命周期、初始化协商、JSON-RPC 编解码、请求关联、会话订阅与错误转换。受管会话视图发送给鉴权网页；Telegram 支持完整展示的命令和文件变更单次审批、权限子集本轮授权及非敏感阻塞问题。权限子集通过编号选择，随后在单独确认消息展示实际授予项和范围。每个 server request 使用 `(进程代次, requestId, threadId, turnId)` 关联。Hook 与 App Server 同时报告同一线程时，以 App Server 为受控交互来源，按已验证的线程标识去重。

**Antigravity 接入边界。** 首期仅交付 Codex。网页审批阶段的待办状态改造只覆盖审批，结构化答题继续后置。daemon 负责操作者鉴权、会话归属、待办管理、重复提交、过期和敏感内容隔离。各协议适配器处理原生消息和可选决定，并根据各自协议的事件更新待办状态，包括取消和结束。`codex app-server` 与 `agy acp` 都使用 stdio JSON-RPC，可复用子进程管理，通用接口待第二个适配器验证后再定。Antigravity 先支持新建托管会话和网页单次允许或拒绝。官方 ACP 支持人工审批和 diff 展示，并沿用原生权限规则。现有实测覆盖已登录环境下的活动上报，开放审批前须验证隔离环境中的登录、有效权限规则与 Auto，以及原生请求能否提供完整审阅上下文和可观测的收尾结果。两项验证通过后，网页单次审批预计为中等增量。同类授权、Telegram 答题和附加已有会话各自验收。[Antigravity ACP 文档](https://antigravity.google/docs/ide/extensions/acp) · [ACP 工具调用协议](https://agentclientprotocol.com/protocol/v1/tool-calls) · [现有验证记录](roadmap.md#原生客户端验收)

### 操作者鉴权

现有 `GET /api/state` 无需令牌，网页 WebSocket 可通过 Origin 校验接入。受控会话的快照、事件订阅、审批或题目正文，以及创建或恢复线程、启动或中断 turn、提交审批或答案等操作，都须验证操作者凭据。HTTP 和 WebSocket 都保留 Host / Origin 校验。现有未鉴权的快照及事件流不得携带受控内容。Telegram 须校验已配对的操作者和回调所属的原消息。

用户在会话审批处按需发起一次性配对：网页显示短时有效的配对码，在本机终端执行网页展示的配对命令后，浏览器通过一次性能力令牌领取凭据并保存。使用 `agentmast operator-token revoke` 撤销；凭据以仅所有者可读写的文件保存在 AgentMast 状态目录中，不从公开页面、静态资源或未鉴权接口直接取得。受控 HTTP 请求使用 `x-agentmast-operator-token`，受控 WebSocket 首条消息发送凭据，未认证前不推送状态。凭据用于阻止未持有凭据的调用方。能读取同一凭据的同账号进程具有相应访问能力。daemon 按入口校验允许的业务字段和目标线程，构造上游 RPC，拒绝客户端传入的原始 RPC 或权限覆盖参数。

## 审批与问题

- 命令审批展示命令和授权范围。存在 `networkApprovalContext` 时，展示协议提供的网络目标和协议类型。文件审批按线程、turn 和 `itemId` 关联 `fileChange` item，展示路径和完整 diff；当前仅在已验证版本中开放完整统一 diff 的普通更新，批准须与展示内容摘要匹配。上下文缺失或渠道展示不完整时，界面隐藏批准入口，daemon 拒绝该渠道的批准。
- daemon 按协议版本和请求类型计算并校验可用决定。命令审批有 `availableDecisions` 时以该字段为上限，缺省或为 `null` 时使用该版本已验证的缺省规则。文件审批使用独立的版本规则。未验证的情况关闭授权选项。规则 amendment 仅在上游提供原文、界面能展示完整内容和范围、用户明确选择时发送。
- `item/permissions/requestApproval` 展示申请的文件和网络权限。daemon 只接受请求范围内的权限子集和该请求允许的 turn / session 授权范围。界面须明确显示实际授予范围。
- 只在 App Server 发出人工请求时创建审批卡片。自动审核结果单独展示。
- `item/tool/requestUserInput` 按题目 ID 解码和校验，提交格式为 `{ "answers": { "<questionId>": { "answers": ["<value>"] } } }`。当前答题仅支持经验证的 `codex-cli 0.171.0-alpha.13.2` 和 `0.173.0-alpha.4.1` 中 `isBlocking: true` 请求；未知版本保持关闭。网页须声明具备结构化答题能力。非阻塞请求及 Desktop 对话的答题接入单独验证。
- 含 `isSecret` 题目的请求只在经鉴权的本地网页呈现和答复。Telegram 仅发送无正文提醒，且不算可答题渠道。AgentMast 仅将敏感答案用于本次上游答复，禁止写入自身的日志、历史和通用事件流。

### 请求收尾

网页与 Telegram 已接入的请求共享同一生命周期，只有成功投递且轮询可用的 Telegram 消息才算操作渠道。daemon 校验并原子占位后，界面显示「提交中」。后续提交收到「提交中」「已处理」或「已过期」提示。收到匹配的 `serverRequest/resolved` 或所属 turn 的终态后关闭待办。该通知也可能由上游清理触发，实际工具和 turn 结果分别读取 `item/completed` 和 `turn/completed`。

每个请求有有限的有效期。最后一个具备该请求操作能力的渠道失联时启动有限重连窗口，以请求原有效期为上限。Telegram 投递失败视为该请求在 Telegram 不可用；对临时错误有限重试，并遵守 Telegram 的重试等待时间，请求结束后取消重试。请求创建时若没有可用渠道，同样启动该窗口。期限到达时，对命令和文件审批提交已验证的取消或拒绝，对权限请求提交空授权，对无法安全取消的阻塞问题发起 `turn/interrupt`。具体答复和中断路径须在支持版本上验证，超时不得自动批准或代答。写入结果不明确时在有限时间内等待上游终态，禁止重放决定。上游仍无响应时回收失联的受管进程，使其待办失效，并明确显示结果未知。

### 文件更新验证与限制

在 `codex-cli 0.171.0-alpha.13.2` 上，临时只读沙箱中的人工审批实验覆盖了单行和 60 行更新：`item/started` 与请求的线程、turn、item ID 匹配，diff 包含测试变更首尾；拒绝后文件未变，单次允许后临时文件按预期修改并收到 `serverRequest/resolved`。上游 [file change 映射源码](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/src/protocol/item_builders.rs) 将 update 的 unified diff 放入 item。在 `0.173.0-alpha.4.1` 使用临时目录实测新建、删除和移动的单次允许及拒绝，核对实际文件结果；60 行新建和删除的拒绝请求保留正文首尾。新建和删除的 diff 是原始正文，移动将目标路径追加在统一 diff 之后。该版本仅对非空且以换行结束的新建或删除正文、完整 hunk 且目标路径一致的移动开放单次批准；界面展示全部正文或 diff、源路径和目标路径。未知版本、超限、缺失或不完整内容以及 `grantRoot` 关闭批准。当前版本生成的协议标记 `grantRoot` 为不稳定，并称其实际生效情况不明确，因此不能将其视为已验证的目录授权。会话级实验中，同一文件的下一次更新未再次请求审批，另一文件仍触发审批；界面明确标识授权范围为本会话内展示的文件。

## 生命周期、隐私与故障

- 子进程按需启动，启动失败或版本不兼容时显示原因；现有 Hook 监控不受影响。daemon 停止时有序关闭自己启动的进程，不终止用户的 Desktop 或其他 Codex 进程。
- 请求、答案和具体命令默认只存在内存；日志记录类型、耗时及脱敏错误，不记录凭据、问答正文或完整工具输入。Telegram 沿用配对及发送边界，不能向其他会话转发。
- 子进程崩溃、stdio 断开或 daemon 重启时，标记对应进程代次的待办失效。旧决定不得重放，未完成的 turn 须在恢复线程后按上游状态判断。
- 限制消息大小、并发数和内存占用。按进程代次、线程和 turn 校验关联关系，拒绝旧回调及跨会话提交。

## 验证计划

1. 自动化测试使用临时状态目录、回环端口和模拟 Telegram。真实验证按用户授权使用当前 Codex home 与 daemon，保留现有登录态和数据。
2. 验证缺失、无效和已撤销的凭据无法读取受控 HTTP 快照或 WebSocket 内容，也无法发起控制操作。覆盖无凭据但携带合法 Origin 的请求、凭据有效但 Origin 不受信任的请求、跨线程 ID 和权限覆盖参数。
3. 验证空闲线程跨 daemon 重启后可恢复，现有 Hook 监控及两种事件来源并存时正确去重。跨进程活跃状态和写入互斥尚未解决，不能视为已通过验收。
4. 用协议 fixture 验证初始化、能力协商和请求关联，覆盖命令、文件、托管网络和权限审批的缺省及未知决定、权限子集和范围。用缺失或截断的 diff、缺失网络目标、过期回调和直接提交验证 daemon 拒绝批准。
5. 模拟双端竞争、最后一个渠道失联、Telegram 投递失败、宽限期内重连、子进程故障和 daemon 重启。确认仅有一次有效提交，期限到达时实际处置上游请求，界面可区分请求关闭与执行结果。
6. 用真实测试会话复核支持版本的单次和会话授权、上游取消或中断、自动审核，以及 daemon 重启后的请求状态。答题上线前验证按 ID 回答、阻塞问题超时，以及 `isSecret` 正文和答案未进入 Telegram、日志或公共事件流。

## 开放问题

- Desktop 是否提供受支持的共享 App Server 或安全附加机制？需查证并实测，未经验证不连接现有运行中线程。
- 需要通过协议实验确定的实现参数包括支持版本和能力、各类型请求的缺省决定、重连与终态等待时长，以及子进程资源回收策略。
- 非阻塞提问、Telegram 表单能力和隐私设置如何接入？

## 后续架构收敛与能力补齐（2026-12-04 审阅结论）

引入 `codex app-server`（以及后续 Antigravity 的 `agy acp`）是由上游 Hook 触发时机决定的正确选型，但当前实现与「一个看板 + Telegram 统一接管 4 平台工作流、覆盖同类请求放行」的目标存在以下待收敛偏离，具体执行项见 [路线图待办](./roadmap.md#四平台统一看板与同类授权改造待办)：

1. **收敛双轨状态与界面，避免演变为独立网页聊天壳**：当前 `SharedSessions`、`/managed/ws`、`ManagedCodex.tsx` 和 `managed-codex.ts` 独立于主看板 `Bus` 之外，导致受管 Codex 会话不进入主 `Sessions` 卡片区、快捷键与 `TokenRace` 统计。后续需把 `SharedSessions` 下沉为 `Bus` 的受管协议适配器（与未来的 `agy acp` 适配器共用托管会话接口），统一使用 `SessionCard`、`ApprovalList` 与同一套 Telegram 推送流；保留未配对不暴露受控正文的鉴权边界，仅在受管卡片内提供轻量的恢复/续发入口。
2. **修复 `suppressCodexHook` 误伤与配对入口不可达**：当前 `suppressCodexHook` 在任一受管线程处于 `running` 时返回 `true`，会全局吞掉本机其他独立 Codex Desktop / CLI 会话的 Hook 事件和 Token 采集；须收窄为仅按已确认归属的受管 `threadId` / `sessionId` 去重。同时普通 Codex Hook 已将 `PermissionRequest` 标记为 `notifyKind = 'other'`，不再进入 `waiting_terminal`，须在主看板提供不依赖该状态的操作者配对入口。
3. **补齐「Approve for 类似的所有请求」与跨端会话级授权**：上游协议已在 `item/commandExecution/requestApproval` 提供 `proposedExecpolicyAmendment` 和 `proposedNetworkPolicyAmendments`，支持以 `acceptWithExecpolicyAmendment` 持久放行同类前缀命令；`item/permissions/requestApproval` 也支持 `session` 授权范围。后续需在完整展示规则原文的前提下，向鉴权网页和已配对 Telegram 同步开放 `acceptForSession`、规则 amendment 批准及 `session` 级权限授权，不再把 Telegram 一刀切限制为仅单次批准。
4. **去除 Alpha 版本号硬编码锁死**：当前 `app-server.ts` 仅硬编码匹配 `0.171.0-alpha.13.2` 与 `0.173.0-alpha.4.1`，升级 Codex CLI 会导致文件审批、权限审批和阻塞式答题降级并触发 `turn/interrupt`。后续改为「最低支持版本 + 协议载荷结构校验」门控，仅对未知字段或不完整上下文保守关闭批准按钮。

参考：[Codex App Server](https://learn.chatgpt.com/docs/app-server)、[PermissionRequest 审核者问题](https://github.com/openai/codex/issues/23465)、[共享 App Server 的 CLI / Telegram 示例](https://github.com/zhang0098/codex-telegram-bridge)。
