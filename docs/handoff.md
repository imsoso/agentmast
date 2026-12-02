# AgentMast 编码交接

从 [文档索引](./README.md) 找设计与架构，从 [路线图](./roadmap.md) 找技术验收和公开发布待办。GitHub 仓库为 `imsoso/agentdeck`，产品名是 AgentMast，npm 包名和 CLI 命令均为 `agentmast`。

## 接手时的状态

- `agentmast@0.1.1` 已发布到 npm。用 `npx agentmast demo` 体验预设剧本，用 `agentmast up` 启动实时看板。历史项目名仍用于仓库目录和本机 `~/.agentdeck` 状态目录。
- Claude Code 和 Codex 已接入会话 Token 自动统计。本地源码已加入 ZCode 会话 Token 采集和 Live 模式基准数据导入，发布验收、Antigravity 用量和 Coding Plan 剩余额度仍在路线图中。
- Codex 审批已接入网页和 Telegram。ZCode 远程审批只处理带可信原生调用 ID 的请求，缺少 ID 时回 ZCode 原生确认。Antigravity 已验证会话和工具活动上报，审批继续在客户端处理。
- 下一项验收是用真实 Codex 请求走一遍 Telegram 手机审批，再验证网页抢先处理时 Telegram 消息会更新。以 [原生客户端验收](./roadmap.md#原生客户端验收) 为准记录结果。
- GitHub 最近一次确认仍是私有仓库。公开前的检查、根 README、关键词和推广素材见 [GitHub 公开与推广待办](./roadmap.md#github-公开与推广待办)。

## 复制到新编码对话的 Prompt

```text
接手 AgentMast 的后续编码。当前工作区应为 AgentMast 仓库根目录，GitHub 仓库为 imsoso/agentdeck，npm 包和 CLI 都叫 agentmast。

先读项目 AGENTS.md（若存在）、docs/README.md、docs/handoff.md、docs/roadmap.md 和 docs/architecture.md，检查 Git 状态与 origin/main，保留已有改动。辨认已实现、已验收和待确认的部分。

先推进一个可验收的任务。默认优先用真实 Codex 原生审批验证 Telegram 手机处理，以及网页先处理时手机消息是否更新。有账号或真机步骤需要我介入时，继续做能独立完成的验证和公开发布准备。若我要先做发布准备，按 docs/roadmap.md 里的 GitHub 公开与推广待办推进根 README、GitHub 搜索关键词和 npm 包页面。

涉及代码或包元数据的改动，从仓库根目录运行 npm run typecheck、npm test 和 npm run build，并验证改动所对应的 CLI 或界面入口。把已完成的任务和实际验收结果更新到路线图。需要公开 GitHub、发布 npm 或对外发文章时，由我另行确认。
```
