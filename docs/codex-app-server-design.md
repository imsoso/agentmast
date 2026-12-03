# Codex App Server 接入设计（待评审）

状态：提案，尚未实现。目标是在不改变现有 Codex 权限策略的前提下，让 AgentMast 管理的 Codex 会话支持网页和 Telegram 审批、会话授权选项及提问回答。现有 Desktop 会话是否能无中断附加尚未验证，不作为首期承诺。

## 需要评审的决定

1. **进程归属**：推荐在现有 AgentMast daemon 中增加管理器，按需启动独立的 `codex app-server` 子进程；AgentMast 自身不实现 Codex 协议服务。首期采用子进程 stdio，避免新增监听端口。
2. **会话入口**：首期仅提供由 AgentMast 显式创建或恢复的会话；原有 Hook 继续观察外部 Desktop / CLI 会话。恢复历史 thread 不等于附加另一个进程正在执行的 turn，不自动迁移运行中会话。
3. **权限选择**：沿用 Codex 的有效配置和管理员约束，不为了远程控制自动切换 `approval_policy`、审核者、沙箱或权限范围。只展示协议实际提供且语义清晰的决定；不自行生成“同类允许”规则。
4. **断线语义**：审批和回答以 App Server 的待处理请求为准。失联、超时、其他客户端抢先处理时标记失效，不自动批准；具体超时 / 取消行为由协议及实验确认后实现。
5. **首期产品范围**：先支持 AgentMast 管理的本地会话和网页审批，再接 Telegram；Desktop 双端共享与自动附加单列验证，不作为验收前提。

## 现状和边界

当前 AgentMast daemon 已维护 Web / Telegram 连接、会话状态和内存中的审批及问题；外部客户端通过 Hook 上报。Codex `PermissionRequest` Hook 在原生审核前运行，且不提供可靠的当前审核者，故当前实现将审批交还 Codex。通过它恢复远程审批会重新遇到自动审核被提前接管的问题。

[Codex App Server 协议](https://learn.chatgpt.com/docs/app-server)支持线程、turn、服务端发起的审批请求和客户端答复。协议还提供线程恢复；恢复已保存 thread 与附加另一 App Server 的活跃 turn 是不同操作。权限及可用选项要以运行版本的协议和实际消息为准。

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

管理器负责子进程生命周期、初始化协商、JSON-RPC 编解码、请求 ID 关联、会话订阅与错误转换；现有 Bus 负责向网页和 Telegram 发布视图。每个 server request 使用 `(进程代次, requestId, threadId, turnId)` 关联，单一决策生效；`serverRequest/resolved` 或 turn 结束后关闭卡片。Hook 与 App Server 同时报告同一会话时，以 App Server 为受控交互来源，去重逻辑需通过实际事件验证，不能只靠猜测的标题或路径合并。

## 审批与问题

- 命令执行和文件变更：转发原生请求内容，按具体请求允许的决定展示单次允许、会话允许、拒绝或取消。命令规则修改仅在协议提供明确的 amendment、界面展示原文及作用范围且用户显式选择时发送。
- `item/permissions/requestApproval`：显示请求的文件 / 网络范围，只能选择请求范围内的权限；turn / session 范围不得扩大。
- 自动审核：保留 Codex 配置；只在 App Server 实际发出人工请求时创建审批。自动审核结果与人工请求分别展示，不假设所有自动审核失败都会转人工。
- 问题：对协议支持的同步 `tool/requestUserInput` 转发选项和答案，遵守取消、过期及原生完成事件。异步问题及已有 Desktop 对话的回复接入仍需单独验证，不能把普通文本或审批 Reply 当成结构化答案。
- Telegram 和网页使用同一待处理请求；任何一端处理后其他按钮失效，重复点击返回已处理提示。授权范围必须在按钮和确认界面明确显示，原生请求不提供的选项不显示。

## 生命周期、隐私与故障

- 子进程按需启动，启动失败或版本不兼容时显示原因；现有 Hook 监控不受影响。daemon 停止时有序关闭自己启动的进程，不终止用户的 Desktop 或其他 Codex 进程。
- 请求、答案和具体命令默认只存在内存；日志记录类型、耗时及脱敏错误，不记录凭据、问答正文或完整工具输入。Telegram 沿用配对及发送边界，不能向其他会话转发。
- 子进程崩溃、通信中断或 daemon 重启时，标记待处理请求失效，不能重放旧决定；恢复线程和未完成工作须按上游协议验证，不能保证 turn 自动续跑。
- 继续使用现有本机 API 鉴权与 Origin 校验；App Server stdio 不向公网或其他本地进程暴露。限制消息大小、并发数及内存，并防范错误输入和跨会话 ID 混淆。

## 验证计划

1. 使用临时 `AGENTDECK_STATE_DIR`、独立临时 Codex 环境、回环临时端口和模拟 Telegram；不能修改用户的登录态或当前服务。
2. 用协议 fixture 验证初始化、线程创建与恢复、请求关联、不同审批类型及原生可用决定、双端竞争和过期请求。
3. 模拟自动审核成功 / 拒绝、手动审核、turn 中断、子进程崩溃与重连；确认不会自动批准、重复执行或发送已失效的授权。
4. 单独启动真实测试会话，对照 Codex 原生显示验证单次 / 会话授权、结构化问题、取消和 daemon 重启；不把模拟回放当成真实客户端验收。
5. 验证现有 Desktop / CLI Hook 监控仍工作，以及两个来源并存时不会混淆或覆盖会话。

## 开放问题

- Desktop 是否提供受支持的共享 App Server 或安全附加机制？需查证并实测，未经验证不连接现有运行中线程。
- 所用 Codex 版本对多客户端订阅、审批决策竞争、自动审核事件和断线后的待处理请求分别有什么保证？
- 是否需要一个管理器对应多个 Codex 进程以隔离不同 `CODEX_HOME` / 工作环境？首期限制和资源回收策略须根据实验确定。
- 提问的同步与异步接口、Telegram 表单能力以及内容传输隐私设置，应如何呈现？

参考：[Codex App Server](https://learn.chatgpt.com/docs/app-server)、[PermissionRequest 审核者问题](https://github.com/openai/codex/issues/23465)、[共享 App Server 的 CLI / Telegram 示例](https://github.com/zhang0098/codex-telegram-bridge)。
