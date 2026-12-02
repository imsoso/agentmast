# AgentDeck 文档索引

| 文档 | 内容 |
|---|---|
| [PRD.md](./PRD.md) | 定位、目标、用户故事与验收、功能范围、非功能需求 |
| [architecture.md](./architecture.md) | 技术栈、架构图、目录结构、领域模型、HTTP/WS 契约、Hook / PTY / 策略 / Telegram 设计、风险 |
| [demo-storyboard.md](./demo-storyboard.md) | 30 秒分镜、剧本时间轴、录制与后期指南、发布文案 |
| [roadmap.md](./roadmap.md) | v0.1 每日里程碑、v0.2 打磨项、Token 基准方法 |
| [decisions.md](./decisions.md) | 技术决策记录 ADR-001～005（监听机制、Token 数据、技术栈、统计口径、安全模型）及待定事项 |

> v1.1（2026-12-01）：已根据审阅修订，内容包括 WS 鉴权、并发审批、hook 冷启动、超时链路、Token 口径、状态机异常路径、Telegram 细节、CLI 总表。

> ⚠️ `packages/` 下是叫停前写的部分 D1 代码草稿，**和 v1.1 契约还没对齐**（例如 `pendingApprovalId` 单数、缺少 `cacheCreation`、WS 没有 Host / Token 校验）。开工时以 [architecture.md §4–5](./architecture.md#4-领域模型) 为准修改。

## 运行 Demo

在仓库根目录用 Node.js 20 或更新版本从源码运行。

```sh
npm install
npm run demo
```

npm 版本发布后，可在任意目录运行 `npx agentdeck-local demo`。全局安装使用 `npm install -g agentdeck-local`，安装后的命令是 `agentdeck`。
