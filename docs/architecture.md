# AgentMast 架构与接口契约

> 适用版本：v0.1.x。修订记录：v1.3（2026-12-04）对齐 [ADR-006](./decisions.md#adr-006-四平台审批架构原生自动审批优先按上游边界分工单看板收敛) 与 [ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起)：确立「原生自动审批优先 + 真正需要人工拍板才接管 + 同类授权覆盖 + 原客户端发起的透明桥接（0 手动配对、0 填路径、0 输 Session）」原则，废除网页建会话 / 输 ID 恢复 / 手动配对表单。

## 1. 技术栈（当前实现与收敛目标）

| 层 | 选型 |
|---|---|
| 运行时 | Node ≥ 20 + TypeScript，单进程 daemon |
| HTTP / WS | `node:http` + `ws`（不引框架，依赖越少越好） |
| 存储 | 内存状态 + `~/.agentdeck/events.jsonl` 追加日志（仅保留工具名与脱敏摘要，剔除命令参数、提示词、问答及模型回复；超过 2 MB 自动轮转，敏感问答与审批输入仅驻内存） |
| Claude Code / ZCode 接入 | 官方 Hooks（轻量 `dist/hook.js` 入口）；人工审批直接接入原生 `PermissionRequest` Hook |
| Codex 接入 | 本机回环 `codex app-server --listen ws://` + 串联代理和透明终端入口 `agentmast codex`；未挂载窗口由官方 Hooks + rollout JSONL 兜底观测 |
| Antigravity 接入 | 面向 ACP 编辑器走 `agentmast acp-proxy`（透明 stdio JSON-RPC 代理包装 `agy acp`）；独立桌面端与 CLI 走官方 Hooks（`PreToolUse` 返回 `allow`）+ transcript JSONL 观测 |
| Telegram | grammY，长轮询 |
| Web | React 18 + Vite + Tailwind v4 + Motion |
| 打包 | npm 包名为 `agentmast`，CLI 命令为 `agentmast`。tsup 打包 CLI，Web 构建产物放进 `dist/web` |
| 测试 | Vitest：状态机、各端 Hook 契约快照、协议桥接生命周期、鉴权与超时链路测试 |

## 2. 总体架构

```mermaid
flowchart LR
  subgraph HookAgents["本地 Agent 会话（Hook 直连通道）"]
    CC["Claude Code / ZCode\n（PermissionRequest 在自动规则之后）"]
    OBS["未挂载独立窗口：Codex Desktop / Antigravity\n（Hook 仅上报活动与路径）"]
  end
  subgraph BridgeAgents["原客户端发起 + 串联 JSON-RPC 仲裁代理（自动审核后才抛人工请求）"]
    CXTUI["原生终端 TUI（agentmast codex / --remote）"] <-->|"本机独立令牌 WS"| CAS["Daemon 串联仲裁代理 <-> codex app-server"]
    IDE["ACP 编辑器（VS Code / Zed 等）"] <-->|"串联 stdio 仲裁代理"| ACP["agentmast acp-proxy <-> agy acp"]
  end
  CC -- "hook stdin JSON" --> HK["dist/hook.js（轻量入口）"]
  OBS -- "hook stdin JSON" --> HK
  HK -- "POST /api/events\nPOST /api/approvals（阻塞）\nPOST /api/input-requests（阻塞）" --> BUS["Daemon: Bus + 统一状态机"]
  CAS --> BUS
  ACP -.-> BUS
  RP["Replay 剧本"] --> BUS
  BUS <--> TG["Telegram Bot"]
  BUS <--> WEB["Web 看板（Origin + 启动命令自动授予短时凭据）"]
  BUS --> LOG["events.jsonl"]
  TR["transcript / sqlite"] --> TOK["Token 与回复摘录采集"] --> BUS
  BENCH["--benchmark 数据集"] --> BUS
```

> **当前接入**：Codex 原生终端由 `agentmast codex` 连接串联代理；网页通过本机命令的一次性引导票据自动获得短时凭据，不提供新建、恢复或聊天表单。独立 Desktop 会话仍通过 Hook 观测。

### 2.1 进程模型
- `agentmast up`：常驻 daemon，运行 HTTP/WS、Telegram 长轮询、transcript 用量采集，并按需托管本机回环共享 `codex app-server --listen ws://`。
- `dist/hook.js`（及 `agentmast hook`）：各客户端每次触发 Hook 时启动的短命进程。**不能加载重依赖**（见 §6.1.3）：从 stdin 读入 JSON，转发给 daemon，仅在原生 `PermissionRequest` 或 `AskUserQuestion` 需要远程接管时阻塞等待决定，其余事件非阻塞快速退出。
- `agentmast codex` / `agentmast acp-proxy`（改造待办）：透明终端包装与 ACP stdio 中间人代理，让用户在原本的终端目录或编辑器里无感启动会话，自动挂入 daemon 审批流。
- `agentmast demo`：不加载真实 Hooks 和 Telegram 的 daemon，只播放预设剧本。

### 2.2 CLI 子命令总表

| 命令 | 状态 | 说明 |
|---|---|---|
| `agentmast demo [--scenario video] [--loop] [--speed 1] [--delay 1.5] [--port 7788] [--no-open]` | 已实现 | 播放内置剧本，不需要任何配置 |
| `agentmast up [--port 7788] [--approval-timeout 300] [--benchmark <dataset.json>] [--no-open]` | 已实现 | 启动实时模式的 daemon |
| `agentmast install-hooks [--codex\|--zcode\|--antigravity] [--project]` | 已实现 | 安装对应客户端 Hook（默认 Claude Code），写入前自动备份 |
| `agentmast uninstall-hooks [--codex\|--zcode\|--antigravity] [--project]` | 已实现 | 卸载 AgentMast 安装的 Hook 并还原 |
| `agentmast hook ...` | 已实现 | 由各客户端的 Hook 进程调用（安装配置直接指向 `dist/hook.js`） |
| `agentmast telegram setup` | 已实现 | 配置 bot token，并在私聊完成限时配对 |
| `agentmast codex [args...]` | 已实现 | 在当前终端目录（支持原生 `resume` 选择器）以独立代理令牌启动连入 daemon 串联代理的原生 Codex TUI |
| `agentmast acp-proxy [-- agy acp ...]` | P1 进行中 | 串联代理 `IDE <-> agy acp` stdio JSON-RPC 流；完整上下文的单次审批已接入仲裁，真实编辑器验收与 Token 同步待完成 |
| `agentmast open` | 已实现 | 打开看板并自动授予短时网页凭据 |
| `agentmast operator-token revoke` | 已实现 | 吊销当前网页短时操作者凭据 |
| `agentmast bench` / `pause` / `resume` | 路线图待办 | 实测基准生成与临时停用远程审批 |

## 3. 目录结构

```
agentdeck/
├─ packages/
│  ├─ shared/                 # 共享类型 + 纯函数状态机（前后端共用，打包进 CLI）
│  │  └─ src/{types.ts, state-machine.ts, index.ts}
│  ├─ cli/                    # 发布包 `agentmast`
│  │  └─ src/
│  │     ├─ bin.ts            # 命令分发：只做 argv 解析，其余模块一律动态 import()
│  │     ├─ hook-entry.ts     # 独立打包为 dist/hook.js 的轻量入口
│  │     ├─ local-state.ts    # ~/.agentdeck 状态目录、token、端口与原子写入
│  │     ├─ approval-limits.ts
│  │     ├─ daemon/{bus.ts, server.ts, approval-routing.ts, input-requests.ts, zcode-approvals.ts}
│  │     ├─ adapters/{hook-transport.ts, claude-hooks.ts, codex-hooks.ts, zcode-hooks.ts, antigravity-hooks.ts, native-approval.ts, replay.ts}
│  │     ├─ codex/{app-server.ts, shared-sessions.ts, approval-context.ts, permission-context.ts, user-input.ts, request-lifecycle.ts, operator-credentials.ts, operator-bootstrap.ts}
│  │     ├─ telegram/{bot.ts, managed-codex.ts, input-notices.ts, render.ts, pairing.ts, poll.ts, config.ts}
│  │     ├─ tokens/{transcripts.ts, usage.ts, zcode-usage.ts, benchmark.ts}
│  │     ├─ install/hooks.ts
│  │     └─ scenarios/{video.ts, datasets.ts}
│  └─ web/
│     └─ src/{App.tsx, ws.ts, format.ts, approval-shortcuts.ts, approval-notifications.ts,
│             components/{SessionCard, ApprovalList, InputRequestForm, ManagedCodex, ManagedApproval, ManagedQuestions, TokenRace, PhoneMock, Header, Toasts, Icon}.tsx}
├─ docs/
└─ README.md
```

## 4. 领域模型

> 以本节为契约来源。`packages/shared/src/types.ts` 开工时同步到本节的定义。

```ts
type AgentKind = 'claude-code' | 'codex' | 'zcode' | 'antigravity' | 'generic';
type SessionStatus =
  | 'idle' | 'running'
  | 'waiting_approval'     // AgentMast 拦下的审批：可在 Web / Telegram 远程处理
  | 'waiting_terminal'     // Claude Code 原生权限确认：只能回终端操作，看板上可见
  | 'waiting_input'        // 用户中断本轮，或客户端明确上报等待输入
  | 'turn_done'            // 一轮已完成，下一次输入可让会话继续
  | 'done';

interface TokenUsage { input: number; output: number; cacheRead: number; cacheCreation: number }

interface Session {
  id: string; kind: AgentKind; title: string; cwd: string;
  status: SessionStatus; startedAt: number; lastEventAt: number;
  lastAction?: string;
  lastReply?: string;                 // 仅内存保留的最近助手回复摘录
  pendingInputCount?: number;         // 待回答的 Codex 异步问题数或其他客户端的交互式提问调用数
  pendingApprovalIds: string[];        // 同一会话可能同时挂起多个审批
  tokens: Partial<TokenUsage>;
}
// 「失联」由前端计算，不是状态：status 为 running 或 waiting_*，且 now - lastEventAt > 10min 时显示 stale 标记

interface AgentEvent {
  sessionId: string; kind: AgentKind; ts: number;
  type: 'session_start' | 'prompt' | 'tool_pre' | 'tool_post' | 'notify' | 'stop'
      | 'session_end' | 'usage' | 'reply_preview' | 'input_status' | 'approval_request' | 'approval_resolved';
  title?: string; cwd?: string; text?: string; approvalId?: string;
  replyPreview?: string;
  pendingInputCount?: number;
  inputCallId?: string;             // 内存中匹配交互式提问调用，不写事件日志
  notifyKind?: 'permission_prompt' | 'idle_prompt' | 'other';
  tool?: { name: string; input: unknown };
  usage?: Partial<TokenUsage>;
  usageMode?: 'total'; // 省略时为增量，total 表示替换已知分项
}

interface ApprovalRequest {
  id: string; sessionId: string; createdAt: number; expiresAt: number;
  risk: 'low' | 'medium' | 'high' | 'unrated'; summary: string; ruleId?: string;
  origin?: 'codex' | 'zcode';
  detail: { tool: string; command?: string; filePath?: string; diffPreview?: string; context?: string; description?: string };
}

interface Decision {
  approvalId: string; action: 'approve' | 'reject' | 'reply' | 'defer'; text?: string;
  by: 'web' | 'telegram' | 'timeout' | 'session_end' | 'cancelled' | 'unavailable' | 'replay';
}

interface TokenDataset {
  id: string; task: string; model: string;
  metric: 'cost_usd' | 'context_tokens';   // 统计口径，见 §6.5
  limitBudget: number;                      // 和 metric 同单位，仅用于画「示意额度」条
  measured: boolean;
  variants: {
    id: string; label: string;
    samples: { t: number; cumulative: number }[];
    totals: TokenUsage & { costUsd?: number };  // 原始分项，用于展开明细
  }[];
  meta?: { runs: number; commit?: string; command?: string; recordedAt?: string; claudeCodeVersion?: string };
}
```

Live 看板从 Codex 和 Antigravity 的本地 transcript、ZCode 的本地会话数据库读取最近的助手回复，只保留最多 360 个字符的摘录。摘录不会刷新闲置计时，也不会写入事件日志或 Telegram 消息。

Codex 的异步提问与运行状态独立。看板从现有 Hook 提供的 transcript 读取已发布的问题，按原生问题 ID 匹配已提交的回答。仍有未答题时显示 `Needs input`，本轮完成后保留提示，会话按正常闲置规则收起。新的普通用户消息会清除上一批提问提示。问答在 Codex 内进行，看板只接收数量。

Claude Code、ZCode 和 Antigravity 的交互式提问通过对应提问工具的 PreToolUse / PostToolUse Hook 跟踪，调用 ID 用于去重和匹配结束事件；Claude Code 与 ZCode 的失败事件也会清除对应提示。未提供远程回答表单时，看板显示未结束的提问调用数，并提示在原客户端回答。Stop、会话结束或中断会清除这些阻塞式提问提示；未收到结束事件时也遵循十分钟闲置规则。新增 Claude Code 失败 Hook 需重新安装其 Hook 配置。

Claude Code 的 `AskUserQuestion` 可在具备回答能力的网页或已配对 Telegram 接收：Hook 等待用户回答，按原问题文本组成 `updatedInput.answers` 后交还 Claude。问题和答案仅保存在 daemon 内存，事件日志不记录正文；启用 Telegram 时问题会发送到配对聊天。无可用接收端、格式不支持、发送失败、断线、超时或选择 `Use Claude Code` 时回退原生提问。客户端断线保留三秒重连窗口；同一调用的重复 Hook 共享结果，完成后不重放答案。需要更新 Claude Hook 的 PreToolUse 超时配置。

没有可用远程表单的提问会在卡片上提示用户打开原客户端；桌面通知和配对 Telegram 也会给出相同去向，不包含问题或答案正文。Telegram 按会话及待答数量去重；处理后更新原提醒，临时发送失败时有限重试，远程表单可用时避免重复提醒。

### 4.1 会话状态机

```mermaid
stateDiagram-v2
  [*] --> Idle: session_start
  Idle --> Running: prompt
  WaitingInput --> Running: prompt
  Running --> WaitingApproval: approval_request
  WaitingApproval --> WaitingApproval: approval_request / 部分 resolved
  WaitingApproval --> Running: 最后一个 approval_resolved
  Running --> WaitingTerminal: notify(permission_prompt)
  WaitingTerminal --> Running: tool_post / tool_pre / prompt
  WaitingTerminal --> WaitingInput: stop
  Running --> WaitingInput: stop
  Idle --> WaitingInput: notify(idle_prompt)
  Running --> Done: session_end
  WaitingApproval --> Done: session_end（清理挂起的审批）
  WaitingTerminal --> Done: session_end
  WaitingInput --> Done: session_end
  Idle --> Done: session_end
  Done --> Idle: session_start
```

规则：
1. `approval_request` 把 ID 加进 `pendingApprovalIds`；`approval_resolved` 把它移除；**列表清空时**才回到 Running。不认识的 ID 直接忽略。
2. 在 WaitingApproval 状态下，`tool_pre` / `tool_post` / `notify` 只更新 `lastAction`，不改变状态。
3. `notify` 按 `notifyKind` 处理：`permission_prompt` 从 Running 进入 WaitingTerminal；`idle_prompt` 从 Idle 进入 WaitingInput；其他类型只更新 `lastAction`。
4. `session_end`：daemon 把这个会话所有挂起的审批以 `by: 'session_end'` 结束，Telegram 卡片改写为「会话已结束」。
5. `usage` 在任何状态下都累加，Done 之后也一样（transcript 可能晚到）。
6. 状态机是纯函数 `reduceSession(prev, event) → next`，放在 shared 包，前后端共用，**每一条迁移都有单测**。

## 5. 接口契约

### 5.1 HTTP（daemon 只监听 127.0.0.1:7788）

| 方法 | 路径 | 调用方 | 鉴权 | 请求 | 响应 |
|---|---|---|---|---|---|
| GET | `/api/health` | 任意 | Host | — | `{ ok, mode }` |
| GET | `/api/state` | Web | Host（有 Origin 时校验） | — | `snapshot` |
| POST | `/api/events` | Hook | Host + Token | `AgentEvent`（`ts` 可省略），支持 Hook 附带 `transcriptPath` | `202` |
| POST | `/api/approvals` | hook | Host + Token | `{ sessionId, summary, risk, ruleId, detail, tool }` | **长轮询**：拿到决定返回 `200 Decision`；超时或被取消返回 `204` |
| POST | `/api/input-requests` | Claude Hook | Host + Token | `{ sessionId, callId, questions }` | **长轮询**：回答后返回 `200 { answers }`；回原客户端返回 `204` |
| POST | `/api/approvals/:id/decide` | Web | Host + Origin | `{ action, text? }` | `200` / `404`（已处理或已过期） |
| GET | `/api/tokens/datasets` | Web | Host（有 Origin 时校验） | — | `TokenDataset[]` |

服务端设置：`server.requestTimeout = 0`、`server.timeout = 0`、`server.keepAliveTimeout` 保持默认。长轮询请求在请求体收完之后本来就不受 `requestTimeout` 限制，这里显式设置只是保险，避免以后改 Node 版本出意外。

### 5.2 WebSocket `/ws`

服务端推送（`ServerMessage`）：
`snapshot` · `session_update` · `session_removed` · `approval_created` · `approval_resolved` · `input_request` · `input_resolved`（`outcome: answered | native`）· `token_dataset` · `token_tick` · `toast`

客户端发送（`ClientMessage`）：

```ts
| { type: 'hello'; role: 'web' | 'pty'; supportsInput?: boolean }
| { type: 'answer_input'; id: string; answers?: string[] } // 无 answers 时回原客户端
| { type: 'decide'; decision: { approvalId: string; action: 'approve' | 'reject' | 'reply' | 'defer'; text?: string }; source?: 'phone_mock' }
| { type: 'demo_restart' }                                // 只在 demo 模式下生效
```

### 5.3 安全约束

| 层 | 规则 |
|---|---|
| Host 白名单 | 所有 HTTP 和 WS 请求的 `Host` 必须是 `127.0.0.1:<port>`、`localhost:<port>` 或 `[::1]:<port>`，否则返回 421。这是为了防 DNS rebinding：rebinding 之后同源 GET 不带 Origin，单靠 Origin 校验挡不住 |
| Origin（浏览器） | 浏览器同源 GET 不带 `Origin`，因此 GET 请求在携带 `Origin` 时才校验其为本地地址；POST 请求必须带本地 `Origin` 且要求 `Content-Type: application/json` |
| Token（Hook 与 CLI 代理） | Hook 请求带 `X-AgentDeck-Token`（来自 `~/.agentdeck/token`，权限 0600；`agentdeck` 命名、内部包 `@agentdeck/*` 及 `~/.agentdeck` 目录为向后兼容保留）；`agentmast codex` 连向 daemon 本地代理端口及 daemon 对接后端 `app-server` 使用独立的本机代理令牌，与网页凭据隔离 |
| 短时网页凭据（受控操作必选） | `Host / Origin` 校验浏览器来源，受控审批/问题正文读取与决定提交**强制校验服务端短时网页凭据**（未持有效凭据仅返回脱敏卡片状态）。由本机启动命令（`agentmast up` 及重开看板命令）自动签发一次性引导票据经 `#token=...` 换取短时凭据并清除地址栏，替代旧的手动 6 位码 `agentmast pair`；支持 `operator-token revoke` 立即吊销 |
| WS 握手 | 在 upgrade 阶段校验 Host 与合法本地 Origin（或本地 Token），缺少凭据即拒绝 |
| 审批 ID 与上下文校验 | 审批 ID 一次性生效。受管文件、权限及规则修订只有在渠道完整展示操作和授权范围时才可批准。服务端再校验展示内容对应的哈希及请求状态。 |

### 5.4 超时链路（必须满足严格递增）

| 层 | 默认值 | 行为 |
|---|---|---|
| daemon 审批超时 `approvalTimeoutSec` | 300s | 到期后以 `by: 'timeout'` 结束审批，返回 `204`；Telegram 卡片显示「⏱ 已超时，回到终端处理」 |
| hook 客户端等待 | 590s | `node:http` 请求，**不用全局 `fetch`**：undici 默认等响应头最多 300s，会在第 5 分钟抛错。超时或出错就静默 exit 0 |
| Claude Code hook `timeout` | 600s | 写在 `install-hooks` 生成的配置里 |

启动时校验：`approvalTimeoutSec` 必须 ≤ 580，否则拒绝启动并给出提示。

## 6. Adapter 契约（原生自动审批优先）

四个平台遵循统一的接入分工：先由各客户端执行自身的沙箱、白名单与自动审核，AgentMast **不在 `PreToolUse` 用自有正则拦截普通工具调用**，只在真正需要人类拍板时接管。

### 6.1 Claude Code Hooks

#### 6.1.1 安装
`agentmast install-hooks [--project]` 把 Hook 配置合并进 `~/.claude/settings.json`（加 `--project` 则写入 `.claude/settings.json`）。写入前备份为 `settings.json.agentdeck-bak`。每条配置带 `--agentdeck-hook` 标识，`uninstall-hooks` 只删除自己加的条目。`command` 直接写入当前 `process.execPath` 和 `dist/hook.js` 的绝对路径，不依赖非交互 shell 的 `PATH`；`PreToolUse`（用于接收 `AskUserQuestion`）与 `PermissionRequest` 超时设为 600s，其余非阻塞事件设为 2s。

#### 6.1.2 事件映射与原生审批输出
hook 输入里的公共字段：`session_id`、`transcript_path`、`cwd`、`hook_event_name`。

| Hook | 归一化事件 | 是否阻塞 | 输出 |
|---|---|---|---|
| SessionStart | `session_start`（title = cwd 的目录名） | 否 | 无 |
| UserPromptSubmit | `prompt` | 否 | 无 |
| PreToolUse | `tool_pre`；仅当工具为 `AskUserQuestion` 且具备可用远程答题通道时走 `/api/input-requests` | **仅 `AskUserQuestion` 可阻塞** | 答题完成时返回 `updatedInput.answers` |
| PermissionRequest | 经 `/api/approvals` 进入远程审批（排除 `AskUserQuestion` / `ExitPlanMode`） | **阻塞等待决定** | 见下表 |
| PostToolUse / PostToolUseFailure | `tool_post`；daemon 增量读 transcript 得到 `usage` | 否 | 无 |
| Notification | `notify`，按消息类型映射 `notifyKind` | 否 | 无 |
| Stop | `stop` | 否 | 无 |
| SessionEnd | `session_end` | 否 | 无 |

`PermissionRequest` 的输出（Claude Code 与支持原生调用 ID 的 ZCode 共用 `hookSpecificOutput.decision` 结构）：

| 决定 | stdout |
|---|---|
| approve | `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`；若用户明确选择了已展示的原生权限建议，则附带与原请求匹配的 `updatedPermissions`。未知或不完整的建议不开放远程选择。 |
| reject | `decision: {"behavior":"deny","message":"Rejected in AgentMast."}` |
| reply | `decision: {"behavior":"deny","message":"<用户输入的反馈>"}` |
| defer / 超时 / 无可用通道 / daemon 不在线 | **不输出，exit 0**，交回客户端原生权限弹窗 |

**故障处理**：连接 daemon 的超时为 300ms，连不上就静默退出。所有异常都被吞掉，exit 0。**hook 绝不能因为 AgentMast 自己的问题把 Agent 卡死，也不能替用户自动放行。**

#### 6.1.3 冷启动预算
- 实测：本机空跑 `node -e ''` 约 40ms，这是下限。
- `hook-entry.ts` 只依赖 `node:http`、`node:fs` 和 shared 里的纯类型，打包成独立的小文件 `dist/hook.js`，不加载 daemon、grammY、ws 或剧本模块。
- 目标：非阻塞 hook 的额外延迟 p50 < 100ms、p95 < 150ms。

#### 6.1.4 契约测试
- 快照与单测覆盖各客户端 Hook 样本 → 归一化 `AgentEvent`，以及审批决定 → stdout JSON。
- 集成测试覆盖审批超时、断连回退与 `204` 静默退出。

### 6.2 Codex、ZCode 与 Antigravity Hooks

Codex 的 `PermissionRequest` 在配置的审核者（如 `Approve for me`）之前调用，且不带当前审核者；审核者还能在 turn 中途更改。因此 AgentMast 在 Hook 层对 Codex **不截获决定**，交回原生审核以保留自动审核及原生授权范围，人工审批改由 §6.3 受管协议层处理。

先启动 `agentmast up`，再为需要的客户端安装 Hook，并开启新会话。

- **Codex** 用 `agentmast install-hooks --codex` 安装到 `~/.codex/hooks.json`（加 `--project` 写入 `.codex/hooks.json`），在客户端信任后上报会话状态、工具活动与 rollout Token 用量。
- **ZCode** 用 `agentmast install-hooks --zcode` 安装到 `~/.zcode/cli/config.json`（加 `--project` 使用 `.zcode/config.json` 或复用已有的 `zcode.json`）。只有 `PermissionRequest` 自带原生工具调用 ID 时，AgentMast 才会受理该请求并在重复 Hook 之间复用同一决定；缺少调用 ID 的请求交由 ZCode 原生确认。[ZCode Hooks](https://zcode.z.ai/en/docs/hooks)
- **Antigravity** 用 `agentmast install-hooks --antigravity` 安装到 `~/.gemini/config/hooks.json`（加 `--project` 使用 `.agents/hooks.json`）。`PreToolUse` 固定输出 `{"decision":"allow"}` 以委托给 Antigravity 自身的沙箱与 Auto 权限策略；看板追踪会话、模型调用、工具活动与 transcript 用量。[Antigravity Hooks](https://antigravity.google/docs/hooks)

ZCode 打开或恢复已有对话时可能发出 `SessionStart`，Live 看板在收到实际活动时才建卡。`Stop` 表示当前轮结束；Antigravity 仍有后台任务（`fullyIdle === false`）时，看板继续显示运行中。

### 6.3 串联 JSON-RPC 仲裁代理适配器（Codex 代理与 Antigravity ACP Proxy）

针对无法仅靠 Hook 拿到「自动审核后人工审批」的平台，daemon（或本地 proxy 子进程）**必须位于原生客户端的实际请求路径上担任串联仲裁中间人**（[ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起)），而非旁观订阅者，且**不在网页端提供填目录新建会话、输 ID 恢复会话或聊天输入框**：

- **Codex 串联请求路径代理**：`agentmast codex` 继承当前终端 `pwd`（并支持原生 `resume` 选择器），携带独立代理令牌将原生 `codex --remote ws://127.0.0.1:<proxy-port>` 接入 daemon 本地 WS 代理，daemon 再对接后端 `codex app-server`。沿用 `~/.codex` 原生配置与自动审核策略；当上游发出人工审批或阻塞提问时，daemon 在内部对同一 `(generation, requestId)` 执行**单次原子占位仲裁**——原终端 TUI、持有效短时凭据的本地看板、已配对 Telegram 任一端先给出合法答复，daemon 仅向上游转发唯一一次答复，其余渠道按 `serverRequest/resolved` 或终态关闭待办并使旧按钮失效。
- **Antigravity ACP 串联仲裁代理**：`agentmast acp-proxy` 位于 `ACP 编辑器 ↔ proxy ↔ agy acp` 串联路径上，转发 JSON-RPC 流并同步会话与 Token；当触发 `session/request_permission` 时，由代理层在 IDE 与远程渠道（鉴权看板 / Telegram）之间执行单次仲裁，保证只向 `agy acp` 回传唯一一次原始 `optionId`，妥善处理取消与迟到重复答复（首期验收单次决定与并发仲裁，`allow_always` 的实际生效范围单列验收）。
- **未挂载封闭桌面端兜底**：直接独立启动的 Codex Desktop / Antigravity 2.0 桌面端窗口继续由 §6.2 轻量 Hook 采集状态与 Token，不诱导用户关闭客户端去网页手动恢复。

### 6.4 Replay（demo 模式）

剧本是一个 `Scenario`，由会话列表、Token 数据集和时间轴组成。时间轴步骤有五种：`event`、`approval`、`decide`、`tokenRace`、`toast`。第一个浏览器连上来后延迟 1.5 秒开始播放；按 R 重播；`--loop` 循环；`--speed` 调倍速。观众在网页上抢先点了 Approve 时，剧本里对应的 `decide` 自动跳过。

### 6.5 Token 统计

**实时用量**

- **Claude Code** 从主会话 transcript 的 `assistant` 记录读取 `message.usage`，跳过子会话与合成占位消息。按 `message.id` 和可用的 `requestId` 去重，同一条消息取最后一次记录，分别累计输入、输出、缓存读取和缓存写入。
- **Codex** 读取 rollout 最后一条可用的 `token_count.info.total_token_usage`。总输入里已包含缓存读写，总输出里已包含推理 Token。看板从输入里扣除已单列的缓存部分，防止重复累加。没有提供的分项显示为 `—`。
- daemon 根据受认证 Hook 提供的路径增量读取 JSONL。会话结束后保留短暂的读取窗口以接收晚到的用量。连续 30 分钟没有 Hook 或新用量时回收采集任务，下一次带路径的 Hook 会恢复采集。文件被替换或检测到截断时从头读取。看板收到累计值并替换旧值。transcript 路径和内容留在本机采集进程，事件流和 AgentMast 事件日志只包含用量字段。
- 会话从无用量记录开始时显示「Token usage unavailable」。服务报告的 `0` 显示为实际用量零。无持久 transcript 的会话显示不可用。

**两种统计口径（同时展示，主次分明）**

| 口径 | 定义 | 用途 |
|---|---|---|
| `cost_usd`（**主指标**） | bench 时取 `claude -p --output-format json` 返回的 `total_cost_usd`；实时会话按公开单价估算，明确标注「估算」 | 视频和 README 的标题数字。已经按缓存折扣加权，不会被质疑「注水」 |
| `context_tokens`（副指标） | `input + cacheCreation + cacheRead + output` | 表示模型实际处理了多少上下文；展开明细时显示四个分项 |

> 预期：全量组会大量命中缓存，按费用计算的省流比例**可能明显低于**按 token 计算的比例。视频以 `cost_usd` 为准；两个数都在 README 里公开。

## 7. Telegram Bot

### 7.1 配对流程
1. 执行 `agentmast telegram setup`，粘贴 BotFather 给的 token，终端显示一个 6 位配对码。
2. 在手机上给 bot 发 `/start 123456`，bot 把这个 chat_id 加进白名单，回复「已配对」。
3. 防爆破：配对码 **5 分钟有效**，最多错 **5 次**，错满就作废；**只在 `setup` 命令运行期间**接受配对，平时 bot 收到 `/start` 只回复提示。
4. 白名单以外的 chat 发来的消息和按钮点击一律忽略，并在本地日志里记录。

### 7.2 审批卡片（HTML parse mode）

```
🟠 MEDIUM · billing-tests (Claude Code)
Edit secrets file .env
<pre>+ FEATURE_FLAGS_KEY=sk_live_…</pre>
📁 ~/acme/billing   ⏱ 5 分钟后过期
[ ✅ Approve ] [ ⛔ Reject ] [ 💬 Reply ]
```
- `callback_data` 格式为 `a:<shortId>:<approve|reject|reply>`，不超过 64 字节。shortId 是 UUID 去掉连字符后的前 22 位，daemon 维护短 ID 到完整 ID 的映射。
- 点 Reply 后，bot 发一条带 ForceReply 的消息，用户的回复关联到对应审批。
- 处理之后编辑原消息：去掉按钮，追加结果，例如「✅ 已通过 · 1.8s · via Telegram」。其他结果分别显示为「已在 Web 处理」「⏱ 已超时，回到终端处理」「会话已结束」。
- 命令：`/status` 列出会话和状态；`/mute 30` 静音 30 分钟（期间只推 high 风险）。

### 7.3 推送策略
- **第一条立即发送**，保证 ≤ 2s 的体验。同一会话在 10 秒内新增的审批，**编辑原消息**追加一段和一行按钮，不再发新消息。超过 10 秒，或者原消息里的审批已全部处理，就发新消息。
- `low` 风险默认不推送，只在网页端显示。
- `waiting_terminal`（原生权限确认）可选推送一条纯通知（没有按钮），提醒你回终端处理；默认关闭。

## 8. 风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| 各客户端 Hook 或受管协议变化 | 接入失效或审批降级 | 用真实样本验证协议载荷、实际授权和上游收尾。仅开放该版本已验证的能力，运行时继续拒绝不完整或未知的上下文。 |
| hook 冷启动拖慢每次工具调用 | 体验变差 | 独立的轻量入口 `dist/hook.js` + 绝对路径 + 非阻塞事件 300ms 快速超时（§6.1.3） |
| 远程通道断连 | 当前请求无法在远程处理 | Hook 审批经过刷新宽限期和投递检查后可 `defer` 回原客户端。受管请求按协议在有限窗口后取消、拒绝或中断。 |
| 超时链路配错 | hook 被杀或报错 | 默认值严格递增（300s < 590s < 600s）+ 启动时校验 + 集成测试（§5.4） |
| 受管子进程与原桌面客户端争用同一会话 | 状态冲突 | 恢复空闲线程前要求操作者明确确认原客户端已停止使用；按 `(进程代次, requestId, threadId, turnId)` 关联待办，不重放旧决定 |
| 远程放行高危命令的安全争议 | 口碑风险 | Host + Origin + 本地 Token / `operator-token` 校验、Telegram 配对防爆破、一次性 ID、内容摘要校验、超时绝不放行 |
| 省流数据被质疑 | 可信度 | 主指标用 `cost_usd`；公开任务、原始数据、复现命令、运行次数和客户端版本；模拟数据强制标 simulated |

## 9. 后续架构收敛与改造章节（2026-12-04 实操纠偏基线）

实操验证确认：把 `ManagedCodex` 表单塞进卡片仍然需要「手动配对 + 填工作目录 + 选/输 Session ID 勾选恢复 + 网页聊天」，违背了零摩擦看板定位。后续改造以 [ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起) 为准（对应执行清单见 [roadmap.md](./roadmap.md#四平台统一看板与同类授权改造待办)）：

1. **先打通 Codex 原生 TUI 串联仲裁代理闭环，验证通过后同批移除旧网页表单与手动配对**
   - **P0-1 串联代理与三端单次仲裁验证**：将 daemon 置于 `codex --remote ws://127.0.0.1:<proxy-port>` 与后端 `codex app-server` 的实际请求路径上（使用独立本机代理令牌），提供 `agentmast codex` 继承当前终端 `pwd` 并兼容原生 `resume` 选择器。用真实命令审批验证：桥接层可见请求、终端 TUI / 持短时凭据的网页 / Telegram 任一端可处理、上游只收到一次有效答复且其余端按终态关闭待办（含 TG 批→终端继续、终端批→TG 旧按钮失效），并验证断线回退与未桥接独立桌面会话正常共存。
   - **P0-2 同批拆旧与自动授予强制网页凭据**：在 P0-1 闭环跑通的同一交付批次，移除网页端工作目录新建、最近会话选择、线程 ID 恢复确认框、网页发消息路由及手动 6 位码 `agentmast pair` 弹窗；保留服务端对受控正文与决定的强制凭据校验，改为由本机启动命令自动签发一次性引导票据经 URL `#token=...` 换取短时网页凭据（未持有效凭据的页面仅见脱敏卡片状态）。
2. **补齐各平台「Approve for 类似的所有请求 / 会话级授权」**
   - **Codex（App-Server）**：按原生决定分别处理命令前缀规则（展示 `proposedExecpolicyAmendment` 前缀与持久范围，回传 `acceptWithExecpolicyAmendment`）、会话授权（向鉴权网页和 Telegram 开放 `acceptForSession` 及权限请求的 `scope: "session"`）以及托管网络规则（`proposedNetworkPolicyAmendments` → `applyNetworkPolicyAmendment`）。
   - **Claude Code（及 ZCode Hook）**：解析 Claude Code `PermissionRequest` 输入中的 `permission_suggestions`，在网页和 Telegram 审批卡片提供对应的规则追加 / 会话级放行按钮，批准时通过 `hookSpecificOutput.decision.updatedPermissions` 原样回传；核对 ZCode `PermissionRequest` 是否暴露同类授权字段并按能力对齐。
   - **Antigravity（ACP Proxy）**：按上游 `session/request_permission` 提供的选项及其 `optionId` 回传用户选择；首期先验收单次决定与并发仲裁，`allow_always` 的实际生效范围单独验收。
3. **以串联单次仲裁的 `agentmast acp-proxy` 接入 Antigravity ACP 审批**
   - 不在网页做新建或 `session/load` 恢复表单；`agentmast acp-proxy` 在 `ACP 编辑器 ↔ agy acp` 路径上担任唯一仲裁者，保证 IDE 与远程渠道并存时同一请求只向 `agy` 回传一次原始 `optionId`，覆盖取消与迟到重复答复。
4. **放宽 Telegram 人工审批覆盖面**
   - `telegram/render.ts` 在消息安全且完整呈现待审批操作、全部相关变更及授权范围时，为 Claude Code / ZCode 的 `Edit`、`Write`、`Bash` 等请求开放批准按钮；摘要、截断及缺失上下文的请求引导用户打开本地看板审阅。
5. **按协议能力验证 Codex 版本**
   - 移除固定两个 Alpha 版本号的死锁正则，基于协议结构与上下文完整性动态放行已验证能力，未知或残缺载荷保守关闭批准按钮而不粗暴中断正常会话。
