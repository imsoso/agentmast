# AgentMast 架构与接口契约

> 适用版本：v0.1。修订记录：v1.1（2026-12-01）根据审阅修正以下内容：WS 鉴权、并发审批、hook 冷启动、超时链路、Stop 等待移到 v0.2、Token 统计口径、状态机异常路径、Telegram 细节、CLI 总表。
> Claude Code Hook 的字段名和事件名需在开发时对照官方文档核实，并在 README 中写明已测试的 Claude Code 版本。

## 1. 技术栈（已定稿）

| 层 | 选型 |
|---|---|
| 运行时 | Node ≥ 20 + TypeScript，单进程 daemon |
| HTTP / WS | `node:http` + `ws`（不引框架，依赖越少越好） |
| 存储 | 内存状态 + `~/.agentdeck/events.jsonl` 追加日志 |
| Claude Code 接入 | 官方 Hooks，入口为轻量的 `hook` 子命令（见 §6.1.3） |
| Codex / 通用 CLI 接入 | `node-pty` + `@xterm/headless`（作为可选依赖） |
| Telegram | grammY，长轮询 |
| Web | React 18 + Vite + Tailwind v4 + Motion |
| 打包 | npm 包名为 `agentmast`，CLI 命令为 `agentmast`。tsup 打包 CLI，Web 构建产物放进 `dist/web` |
| 测试 | Vitest：状态机、策略、hook 契约快照（用真实样本）、超时链路集成测试 |

## 2. 总体架构

```mermaid
flowchart LR
  subgraph Agents["本地 Agent 会话"]
    CC1["Claude Code #1"]
    CC2["Claude Code #2"]
    CX["Codex / 通用 CLI"]
  end
  CC1 -- "hook stdin JSON" --> HK["agentmast hook（轻量入口）"]
  CC2 -- "hook stdin JSON" --> HK
  CX -- "PTY 输出" --> PW["agentmast run"]
  RP["Replay 剧本"] --> BUS
  HK -- "POST /api/events 或 /api/approvals（阻塞）" --> BUS["Daemon: Bus + 状态机"]
  PW -- "WS（token 鉴权）上报 / 接收按键指令" --> BUS
  BUS --> POL["策略引擎"]
  BUS <--> TG["Telegram Bot"]
  BUS <--> WEB["Web 看板（Origin 鉴权）"]
  BUS --> LOG["events.jsonl"]
  TR["transcript JSONL"] --> TOK["Token 统计（按 message id 去重）"] --> BUS
  BENCH["agentmast bench"] --> DS["数据集 JSON"] --> BUS
```

### 2.1 进程模型
- `agentmast up`：常驻 daemon，同时运行 HTTP/WS、Telegram 长轮询和 transcript 监听。
- `agentmast hook <event>`：Claude Code 每次触发 hook 时启动一个短命进程。**这个入口不能加载重依赖**（见 §6.1.3）：从 stdin 读入 JSON，转发给 daemon，按需阻塞等待决定，然后把结果写到 stdout 并退出。
- `agentmast run -- <cmd>`：PTY 包装器，在前台运行目标 CLI，带 token 通过 WS 连到 daemon。
- `agentmast demo`：不加载 hooks 和 Telegram 的 daemon，只播放剧本。

### 2.2 CLI 子命令总表

| 命令 | 版本 | 说明 |
|---|---|---|
| `agentmast demo [--scenario video] [--loop] [--speed] [--delay] [--port] [--no-open]` | v0.1 | 播放内置剧本，不需要任何配置 |
| `agentmast up [--port] [--no-open]` | v0.1 | 启动实时模式的 daemon |
| `agentmast install-hooks` / `agentmast uninstall-hooks` | v0.1 | 默认配置 Claude Code。加 `--codex`、`--zcode` 或 `--antigravity` 选择对应客户端，加 `--project` 限定项目。写入前先备份 |
| `agentmast hook` | v0.1 | 由各客户端的 Hook 进程调用 |
| `agentmast policy test <tool> <command-or-path>` | v0.1 | 离线验证一条命令会命中哪条规则 |
| `agentmast telegram setup` | v0.1 | 配置 bot token，并完成配对 |
| `agentmast bench <task> [--runs 3] [--variants baseline,trimmed,fewer]` | v0.1 | 跑 A/B 基准，产出 measured 数据集 |
| `agentmast run -- <cmd...>` | v0.1 P1（beta） | PTY 包装器 |
| `agentmast pause [--for 30m]` / `resume` | v0.2 | 临时停用远程审批，所有规则按 `pass` 处理 |

## 3. 目录结构

```
agentdeck/
├─ packages/
│  ├─ shared/                 # 类型 + 纯函数状态机（前后端共用，不单独发布）
│  │  └─ src/{types.ts, state-machine.ts, policy.ts}
│  ├─ cli/                    # 发布包 `agentmast`
│  │  └─ src/
│  │     ├─ bin.ts            # 命令分发：只做 argv 解析，其余模块一律动态 import()
│  │     ├─ hook-entry.ts     # hook 子命令：只依赖 node:http / node:fs，不 import shared 以外的模块
│  │     ├─ config.ts         # 读写 ~/.agentdeck/config.json
│  │     ├─ daemon/{bus.ts, server.ts, auth.ts}
│  │     ├─ adapters/{claude-hooks.ts, pty-wrapper.ts, replay.ts}
│  │     ├─ telegram/{bot.ts, render.ts, pairing.ts}
│  │     ├─ tokens/{transcript.ts, bench.ts}
│  │     ├─ install/hooks.ts
│  │     └─ scenarios/{video.ts, datasets.ts}
│  └─ web/
│     └─ src/{App.tsx, ws.ts, format.ts,
│             components/{SessionCard, TokenRace, PhoneMock, ApprovalList, Header, Toasts}.tsx}
├─ fixtures/hooks/            # 真实 Claude Code hook stdin 样本（脱敏），用于契约快照测试
├─ bench/tasks/               # A/B 基准任务定义
├─ docs/
└─ README.md / README.zh-CN.md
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
  by: 'web' | 'telegram' | 'timeout' | 'session_end' | 'replay';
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
| GET | `/api/health` | 任意 | Host | — | `{ ok, mode, version }` |
| GET | `/api/state` | Web | Host（有 Origin 时校验） | — | `snapshot` |
| POST | `/api/events` | hook / pty | Host + Token | `AgentEvent`（`ts` 可省略），支持 Hook 附带 `transcriptPath` | `202` |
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
| { type: 'decide'; decision: { approvalId: string; action: 'approve' | 'reject' | 'reply' | 'defer'; text?: string } }
| { type: 'demo_restart' }                                // 只在 demo 模式下生效
| { type: 'pty_event'; event: AgentEvent }                 // 只接受 role=pty 的连接
```
服务端发给 PTY 连接：`{ type: 'inject_keys'; sessionId: string; keys: string }`

### 5.3 安全约束

| 层 | 规则 |
|---|---|
| Host 白名单 | 所有 HTTP 和 WS 请求的 `Host` 必须是 `127.0.0.1:<port>`、`localhost:<port>` 或 `[::1]:<port>`，否则返回 421。这是为了防 DNS rebinding：rebinding 之后同源 GET 不带 Origin，单靠 Origin 校验挡不住 |
| Origin（浏览器） | 浏览器同源 GET 不带 `Origin`，因此 GET 请求在携带 `Origin` 时才校验其为本地地址；POST 请求必须带本地 `Origin` 且要求 `Content-Type: application/json` |
| Token（非浏览器） | hook 和 PTY 带 `X-AgentDeck-Token`，值来自 `~/.agentdeck/token`（权限 0600，首次启动时生成），用常量时间比较 |
| WS 握手 | 在 upgrade 阶段**二选一**：带合法本地 Origin 的连接视为 Web 角色；带合法 Token 的视为 PTY 角色；**两者都没有就拒绝**。Web 角色可以发 `decide`，但不能发 `pty_event`；PTY 角色反过来 |
| 审批 ID | UUID，一次性：第一个决定生效，后面重复的返回 404 或提示「已处理」 |
| 策略的定位 | **规则匹配只是体验层的过滤，不是安全边界。** `bash -c`、变量拼接、别名、脚本文件都能绕过正则。README 的威胁模型要明说：AgentMast 帮你**少漏看**危险操作，不替代沙箱或权限系统 |

### 5.4 超时链路（必须满足严格递增）

| 层 | 默认值 | 行为 |
|---|---|---|
| daemon 审批超时 `approvalTimeoutSec` | 300s | 到期后以 `by: 'timeout'` 结束审批，返回 `204`；Telegram 卡片显示「⏱ 已超时，回到终端处理」 |
| hook 客户端等待 | 590s | `node:http` 请求，**不用全局 `fetch`**：undici 默认等响应头最多 300s，会在第 5 分钟抛错。超时或出错就静默 exit 0 |
| Claude Code hook `timeout` | 600s | 写在 `install-hooks` 生成的配置里 |

启动时校验：`approvalTimeoutSec` 必须 ≤ 580，否则拒绝启动并给出提示。

## 6. Adapter 契约

### 6.1 Claude Code Hooks

#### 6.1.1 安装
`agentmast install-hooks [--project]` 把下面的配置合并进 `~/.claude/settings.json`（加 `--project` 则写入 `.claude/settings.json`）。写入前备份为 `settings.json.agentdeck-bak`。每条配置带 `agentdeck` 标识，`uninstall-hooks` 只删除自己加的条目。

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "agentmast hook session-start" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "agentmast hook prompt" }] }],
    "PreToolUse":       [{ "matcher": "*", "hooks": [{ "type": "command", "command": "agentmast hook pre-tool", "timeout": 600 }] }],
    "PostToolUse":      [{ "matcher": "*", "hooks": [{ "type": "command", "command": "agentmast hook post-tool" }] }],
    "Notification":     [{ "hooks": [{ "type": "command", "command": "agentmast hook notify" }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "agentmast hook stop" }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "agentmast hook session-end" }] }]
  }
}
```
`command` 直接写入当前 `process.execPath` 和同目录 `dist/hook.js` 的绝对路径（形如 `"/abs/path/to/node" "/abs/path/to/dist/hook.js" pre-tool`），不要写 `npx` 或依赖 `PATH` 查找 `agentmast`——既避免非交互 shell 下找不到 nvm/fnm、兼容 Windows，也省去经过 `bin.ts` 分发的一跳。

#### 6.1.2 事件映射
hook 输入里的公共字段：`session_id`、`transcript_path`、`cwd`、`hook_event_name`。

| Hook | 归一化事件 | 是否阻塞 | 输出 |
|---|---|---|---|
| SessionStart | `session_start`（title = cwd 的目录名） | 否 | 无 |
| UserPromptSubmit | `prompt` | 否 | 无 |
| PreToolUse | `tool_pre`；命中 `remote` 规则时走审批 | **仅命中策略时阻塞** | 见下表 |
| PostToolUse | `tool_post`；daemon 增量读 transcript 得到 `usage` | 否 | 无 |
| Notification | `notify`，按消息类型映射 `notifyKind` | 否 | 无 |
| Stop | `stop` | 否（v0.1） | 无。远程续命令见 v0.2 |
| SessionEnd | `session_end` | 否 | 无 |

PreToolUse 的输出：

| 决定 | stdout |
|---|---|
| approve | `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"Approved via Telegram"}}` |
| reject | `permissionDecision: "deny"`，reason 为 `"Rejected by user"` |
| reply | `permissionDecision: "deny"`，reason 为用户输入的文字（Claude 会把它当作反馈，改变做法） |
| 超时 / daemon 不在线 / 策略是 pass | **不输出，exit 0**，交给 Claude Code 原生流程 |
| 策略是 deny | `permissionDecision: "deny"`，reason 为规则说明（不推送给人） |

**故障处理**：连接 daemon 的超时为 300ms，连不上就静默退出。所有异常都被吞掉，exit 0。**hook 绝不能因为 AgentMast 自己的问题把 Agent 卡死，也不能替用户自动放行。**

#### 6.1.3 冷启动预算
- 实测：本机空跑 `node -e ''` 约 40ms，这是下限。
- `hook-entry.ts` 只依赖 `node:http`、`node:fs` 和 shared 里的纯类型，打包成独立的小文件 `dist/hook.js`。`bin.ts` 识别到 `hook` 子命令后直接加载它，**不加载** daemon、grammY、ws 或剧本模块。
- 策略匹配放在 daemon 里做，hook 不读配置文件、不编译正则。
- 目标：非阻塞 hook 的额外延迟 p50 < 100ms、p95 < 150ms；CI 里跑 50 次取统计值。
- 备选（v0.2 评估）：非阻塞事件直接用 `curl -s --max-time 0.3 -H ... --data-binary @-` 上报，约 5–10ms，但不支持 Windows。

#### 6.1.4 契约测试
- `fixtures/hooks/*.json` 是**用真实 Claude Code 录下来的** stdin 样本（脱敏），每种事件至少一份，并记录对应的 Claude Code 版本。
- 快照测试：样本 → 归一化后的 `AgentEvent`；决定 → stdout JSON。
- 集成测试：启动 daemon + hook 子进程，模拟审批等待 6 分钟（用假时钟或缩短配置），断言结果是 `204` 加静默退出，而不是报错。

> 备选：`PermissionRequest` hook 只在原生权限系统要弹确认时触发，可以复用用户已有的权限设置。v0.1 用 PreToolUse + 自有策略，行为可控；v0.2 增加 `--mode permission-request`。

#### ZCode 与 Antigravity Hooks

Codex 的 `PermissionRequest` 在配置的审核者之前调用，且不带当前审核者；审核者还能在 turn 中途更改。AgentMast 对 Codex 不截获决定，交回原生审核，以保留自动审核及原生授权范围。该事件本身不表示一定需要人工审批，因此不会据此发出人工审批通知。

先启动 `agentmast up`，再为需要的客户端安装 Hook，并开启新会话。

- **ZCode** 用 `agentmast install-hooks --zcode` 安装到 `~/.zcode/cli/config.json`。加 `--project` 使用项目的 `.zcode/config.json`，或复用已有的 `zcode.json`。在 ZCode 的 Settings → Hooks 启用 Hook 并信任项目配置。会话状态进入看板。ZCode 的原生 `PermissionRequest` 支持从网页或已配对的 Telegram 接受决定。超时或选择回原应用时恢复原生权限确认。[ZCode Hooks](https://zcode.z.ai/en/docs/hooks)
- **Antigravity** 用 `agentmast install-hooks --antigravity` 安装到 `~/.gemini/config/hooks.json`。加 `--project` 使用 `.agents/hooks.json`。看板追踪会话、模型调用和工具活动。工具权限由 Antigravity 处理。[Antigravity Hooks](https://antigravity.google/docs/hooks)

ZCode 的项目级卸载会检查两个配置位置。只有 `PermissionRequest` 自带原生工具调用 ID 时，AgentMast 才会受理该请求，并在重复 Hook 之间复用同一决定。缺少调用 ID 的请求交由 ZCode 原生确认。Telegram 只展示可安全预览的读取路径，其他请求提示到本地看板查看完整参数。Windows 上的 Antigravity Hook 从 `cmd.exe` 显式启动 PowerShell 并传递标准输入。

ZCode 打开或恢复已有对话时可能发出 `SessionStart`。Live 看板在收到 Prompt、工具调用、权限请求等实际活动时才建卡。再次打开已跟踪的对话不会重置状态或用量。卡片仍按原生会话 ID 区分。

`Stop` 表示当前轮结束。Antigravity 仍有后台任务时，看板继续显示运行中。

### 6.2 审批策略（`~/.agentdeck/config.json` 的 `policy` 字段）

```json
{
  "approvalTimeoutSec": 300,
  "policy": {
    "default": "pass",
    "rules": [
      { "id": "force-push", "tool": "Bash", "command": "\\bgit\\s+push\\b.*(--force\\b|--force-with-lease\\b|\\s-[a-zA-Z]*f\\b)", "risk": "high",   "action": "remote" },
      { "id": "rm-rf",      "tool": "Bash", "command": "\\brm\\s+(-[a-zA-Z]*([rR][a-zA-Z]*f|f[a-zA-Z]*[rR])|(-[a-zA-Z]+\\s+)*(-r|-R|--recursive)\\b.*\\s(-f|--force)\\b|(-[a-zA-Z]+\\s+)*(-f|--force)\\b.*\\s(-r|-R|--recursive)\\b)", "risk": "high", "action": "remote" },
      { "id": "publish",    "tool": "Bash", "command": "\\b(npm|pnpm|yarn)\\s+publish\\b",  "risk": "high",   "action": "remote" },
      { "id": "secrets",    "tool": "Edit|Write|MultiEdit", "path": [".env*", "**/.env*", "**/*.pem"], "risk": "medium", "action": "remote" },
      { "id": "migrations", "tool": "Edit|Write|MultiEdit", "path": ["**/migrations/**"],    "risk": "medium", "action": "remote" },
      { "id": "no-sudo",    "tool": "Bash", "command": "(^|[;&|(]\\s*|\\$\\(\\s*)sudo\\b",   "risk": "high",   "action": "deny" }
    ]
  }
}
```
- 规则按顺序匹配，命中第一条就停。`action` 取 `remote`、`pass` 或 `deny`。
- 示例正则覆盖的写法：`rm -rf`、`rm -fr`、`rm -Rf`、`rm -r -f`、`rm --recursive --force`；`sudo` 出现在行首，或 `;`、`&&`、`|`、`(`、`$(` 之后。`policy.test.ts` 里正例和反例各至少 10 条。
- 再次强调：这些规则是过滤器，不是安全边界（见 §5.3）。

### 6.3 PTY 包装器（beta）

- 用 `node-pty` 启动子进程，原样透传终端输入输出。同时把输出喂给 `@xterm/headless`，每 200ms 读一次屏幕最后 15 行。
- 识别器（每种 CLI 一份配置）：

```ts
interface PromptMatcher {
  kind: AgentKind;
  approval: RegExp;
  idle: RegExp;
  approveKeys: string;
  rejectKeys: string;
  extractCommand?: (screen: string) => string | undefined;
}
```
- Reply 的实现：先发送拒绝的按键，再把用户的文字和回车注入到输入框。
- 已知局限：TUI 文案一改就可能失效，所以识别器配置化，README 写明已测试的版本。识别不了的情况统一显示为 Running。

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
| Claude Code hook 字段或事件变化 | 接入失效 | 锁定已测试版本；用真实样本做契约快照测试；解析时只依赖少数字段 |
| hook 冷启动拖慢每次工具调用 | 体验变差 | 独立的轻量入口 + 绝对路径 + CI 延迟统计（§6.1.3） |
| PreToolUse 阻塞期间终端不能直接回答 | 本地体验变差 | 网页端可以直接审批；v0.2 提供 `agentmast pause` |
| 超时链路配错 | hook 被杀或报错 | 默认值严格递增 + 启动时校验 + 6 分钟集成测试（§5.4） |
| PTY 识别不准 | Codex 状态错乱 | 标 beta；识别器配置化；识别不了统一显示 Running |
| 远程放行危险命令的安全争议 | 口碑风险 | Host + Origin + Token 三层校验、配对码防爆破、一次性 ID、超时不放行；威胁模型写明规则不是安全边界 |
| 省流数据被质疑 | 可信度 | 主指标用 `cost_usd`；公开任务、原始数据、复现命令、运行次数和 Claude Code 版本；模拟数据强制标 simulated |
| 订阅额度规则不公开 | 进度条失真 | 额度条用可配置的「示意额度」`limitBudget`，界面上注明 |
