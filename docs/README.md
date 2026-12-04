# AgentMast 文档索引

[中文快速开始](./README.zh-CN.md) · [English README](../README.md)

| 文档 | 内容 |
|---|---|
| [handoff.md](./handoff.md) | 编码交接 Prompt、四平台当前进度与接手首要待办 |
| [PRD.md](./PRD.md) | 四平台统一看板定位、目标、用户故事与验收、功能边界 |
| [codex-app-server-design.md](./codex-app-server-design.md) | Codex 受管协议接入设计、当前限制与收敛计划 |
| [architecture.md](./architecture.md) | 技术栈、架构图、领域模型、接口契约、Hook / 受管协议分工及 §9 后续收敛改造 |
| [demo-storyboard.md](./demo-storyboard.md) | 30 秒分镜、剧本时间轴、录制与后期指南、发布文案 |
| [roadmap.md](./roadmap.md) | 四平台统一看板与同类授权改造待办、客户端验收、推广待办与 Token 基准方法 |
| [decisions.md](./decisions.md) | 技术决策记录 ADR-001～007（原生自动审批优先、单看板收敛与原客户端零摩擦桥接铁律） |

> v1.3（2026-12-04）：新增 ADR-007 实操纠偏——废除网页端手动配对、填目录新建会话与输 Session ID 恢复表单，统一改为原客户端发起 + 透明协议桥接（Codex 共享 `--listen ws://` + `agentmast codex`、Antigravity `agentmast acp-proxy`）。

> 用 [roadmap.md](./roadmap.md) 跟踪尚未验收的功能，修改领域模型和接口时参考 [architecture.md §4–5](./architecture.md#4-领域模型)。

## 运行 Demo

在仓库根目录用 Node.js 20 或更新版本从源码运行。

```sh
npm install
npm run demo
```

也可以在任意目录用已发布的 npm 包运行 `npx agentmast demo`。全局安装使用 `npm install -g agentmast`，安装后的命令是 `agentmast`。
