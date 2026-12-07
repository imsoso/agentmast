# AgentMast 编码交接

从 [文档索引](./README.md) 找设计与架构，从 [路线图](./roadmap.md) 找架构收敛、技术验收和公开发布待办。GitHub 仓库为 `imsoso/agentmast`，产品名是 AgentMast，npm 包名和 CLI 命令均为 `agentmast`。

## 接手时的状态（2026-12-04 实操纠偏更新）

- **产品基线**：`agentmast@0.1.1` 已发布到 npm，GitHub 仓库 `imsoso/agentmast` 已公开。用 `npx agentmast demo` 体验预设剧本，用 `agentmast up` 启动实时看板。历史项目名仍用于本地仓库目录与 `~/.agentdeck` 状态目录。
- **核心架构与零摩擦铁律（见 [ADR-006](./decisions.md#adr-006-四平台审批架构原生自动审批优先按上游边界分工单看板收敛)、[ADR-007](./decisions.md#adr-007-零摩擦接入铁律废除网页建会话输-id-恢复与手动配对统一由原客户端发起) 与 [architecture.md](./architecture.md)）**：
  1. 一张本地看板 + Telegram 统一接管 4 个平台（Claude Code、Codex、ZCode、Antigravity）工作流；**不自建 `PreToolUse` 正则拦截器抢跑原生自动审批**，先跑各端原生沙箱与自动审核（如 Codex `Approve for me`），真正要人类拍板时才接管，并覆盖单次、会话级与「批准类似请求」。
  2. **彻底禁止网页端「手动敲配对码（`agentmast pair`）+ 手动填 `cwd` 路径新建会话 + 手动选/输 `threadId` 勾选 Resume + 网页聊天输入框」**：实操验证确认这套交互不可用。会话必须永远从用户原本的终端 / IDE 发起，看板体验必须是 **0 手动配对、0 填路径、0 输 Session ID**。
- **四平台当前进度与首要改造**：
  - **Claude Code / ZCode**：已实现终端/桌面零感发起 + `PermissionRequest` Hook 接管；网页与 Telegram 可选择完整展示的原生权限建议并通过 `updatedPermissions` 原样回传，未知授权范围只能在原客户端选择。
    ZCode 4.0.0 官方源码当前未将内部 `suggestedPermissionUpdates` 传给 PermissionRequest Hook；隔离真实 CLI 的 Bash 请求实测也未包含建议字段，因此不能向远端提供该请求的同类授权选项。
    2026-12-07：ZCode 4.0.0 已通过真实模型 + 真机 Telegram 验收（Telegram 批准执行与终端先拒绝收敛）；Claude Code 因本机无订阅暂缓真实终端验收。
  - **Codex（P0 与 P1 已完成）**：`agentmast codex` 通过 daemon 串联代理保留原生 TUI；单次命令审批、持久命令前缀、会话权限及命令/主机选项均可由终端、鉴权网页或 Telegram 抢先处理。真实终端/TG 双向测试、原生 `resume`、看板断线回退及独立 Codex Desktop 并行共存已验证；并已修复 Telegram 单条请求直接数字回复与 `ephemeral: true` 内部线程过滤，授权看板 Token 显示正常。
  - **Antigravity（Hook 观测与 P1 `acp-proxy` 首期单次审批已完成）**：`Antigravity.app` 桌面端在有效操作者凭据下已验证 Hook 状态与 Token 同步（桌面端原生审批不走代理）；`agentmast acp-proxy -- agy acp` 已通过真实模型 + 真机 Telegram 单次审批验证，并在隔离环境中验证远程批准、模拟 IDE 抢先拒绝、旧审批失效及 `transcript.jsonl` Token 同步。第三方 GUI ACP 编辑器待有对应客户端时补充；`allow_always` 生效范围归入 P2 单列验收。
- **接手首要待办**：P0 收敛、审批卡片字体、Codex P1（持久前缀与会话授权）、ZCode 4.0.0 真实模型 + 真机 Telegram，以及 Antigravity 桌面端 Hook Token 同步与 `acp-proxy` 真机 Telegram 单次审批已完成验收。继续按 [四平台统一看板与同类授权改造待办](./roadmap.md#四平台统一看板与同类授权改造待办) 与其余章节推进以下未完成工作：
  - **P2｜Antigravity `allow_always` 生效范围与扩展验收（2026-12-07 已核查 `agy acp 1.5.15`，保持保守关闭）**：隔离实测 `run_command`（默认与 `--sandbox`）仅提供 `allow_once` 与 `reject_once`（未提供 `allow_always`），`write_to_file`/`view_file`/`read_url_content` 默认不触发权限请求，`session/cancel` 可正常取消待批轮次；因无可验证持久范围与撤销语义的 `allow_always`，继续保持不对看板和 Telegram 开放，待上游提供可验证选项后再行验收。
  - **P2｜Codex 托管网络规则修订与协议边界待办（2026-12-07 已核对 `codex-cli 0.174.0-alpha.17`）**：`grantRoot` 在上游协议中仍标为 `[UNSTABLE]`、`isBlocking !== true` 非阻塞提问与空文件/无末尾换行 `add`/`delete` 继续保持保守关闭，`requirements.toml` 受管网络在隔离 `CODEX_HOME` 无法触发仍保持关闭；`ba28bd0` 投递重试已合入源码并由单测覆盖，待重启本地全局 daemon 做真机/断网验收。
  - **P1｜Claude Code 真实客户端与 Telegram 验收（本机无订阅，暂缓）**：待有可用账号时，补测 `permission_suggestions`、`Edit`/`Write`/`Bash` 及 `AskUserQuestion` 的真机验收。
  - **全局包同步与发布准备**：当前 `/opt/homebrew/bin/agentmast`（`0.1.1`，2026-12-02 构建）仍指向旧版全局安装；本地可通过 `npm link`（在 `packages/cli`）或 `node packages/cli/dist/bin.js` 使用当前构建。待后续推进根 `README.md` 能力矩阵更新与下一个 npm 版本发布（发布与推送前须由用户确认）。

## 复制到新编码对话的 Prompt

```text
接手 AgentMast 的后续编码。当前工作区为 /Users/soso/Work/develop/codes/projects/agentdeck（分支 codex/agentmast-open-source），GitHub 仓库为 imsoso/agentmast，npm 包和 CLI 均为 agentmast。

先读项目 AGENTS.md、docs/README.md、docs/handoff.md、docs/decisions.md（重点看 ADR-005、ADR-006、ADR-007）、docs/architecture.md（重点看 §5.3、§6.3 与 §9）和 docs/roadmap.md，检查 Git 状态与最近提交（保留 untracked 的 localDocs/ 与本机 ~/.agentdeck 登录态）。

当前进度：P0 全部完成；P1 中 Codex 持久前缀/会话权限、ZCode 4.0.0 真实模型+真机 Telegram、以及 Antigravity 桌面端 Hook Token 同步与 acp-proxy 真实模型+真机 Telegram 单次审批已验收；Claude Code 因无订阅暂缓，勿作为阻塞项。

按 docs/roadmap.md 从第一个未完成的高优工程项继续：
1. 先调研并实现/验证「P2｜Antigravity allow_always 生效范围与扩展验收」（先用隔离真实 agy acp 核实 allow_always 在不同工具下的持久范围与取消语义，确认无越权风险后再评估开放给看板和 Telegram）。
2. 推进「Codex app-server 协议细节与真机验收待办」中可用自动化与隔离真实 app-server 覆盖的项（如目录授权 grantRoot 实际效果、文件边界与投递重试/非阻塞问题边界；受管网络 requirements.toml 若本机无法触发则先保持保守关闭并记录条件）。
3. 完成后梳理本地全局 CLI 链接状态与 docs/roadmap.md 中剩余公开/文档待办（如根 README），向我汇报可推进项。

遵守 AGENTS.md 对集成测试的限制（隔离临时 AGENTDECK_STATE_DIR、回环端口、合成凭据、不触碰真实配置）。涉及代码改动时运行 npm run typecheck、npm test 和 npm run build，同步更新 docs/roadmap.md 和 docs/handoff.md 并仅提交本任务相关改动；不要推送远端或发布 npm。
```
