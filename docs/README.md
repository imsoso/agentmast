# AgentMast 文档索引

[中文快速开始](./README.zh-CN.md) · [English README](../README.md)

| 文档 | 内容 |
|---|---|
| [handoff.md](./handoff.md) | 编码交接 Prompt、版本现状和接手后的第一项工作 |
| [PRD.md](./PRD.md) | 定位、目标、用户故事与验收、功能范围、非功能需求 |
| [codex-app-server-design.md](./codex-app-server-design.md) | Codex 受控会话、远程审批和提问接入设计与当前限制 |
| [architecture.md](./architecture.md) | 技术栈、架构图、目录结构、领域模型、HTTP/WS 契约、Hook / PTY / 策略 / Telegram 设计、风险 |
| [demo-storyboard.md](./demo-storyboard.md) | 30 秒分镜、剧本时间轴、录制与后期指南、发布文案 |
| [roadmap.md](./roadmap.md) | 技术验收、GitHub 公开与推广待办、v0.2 打磨项、Token 基准方法 |
| [decisions.md](./decisions.md) | 技术决策记录 ADR-001～005（监听机制、Token 数据、技术栈、统计口径、安全模型）及待定事项 |

> v1.1（2026-12-01）：已根据审阅修订，内容包括 WS 鉴权、并发审批、hook 冷启动、超时链路、Token 口径、状态机异常路径、Telegram 细节、CLI 总表。

> 用 [roadmap.md](./roadmap.md) 跟踪尚未验收的功能，修改领域模型和接口时参考 [architecture.md §4–5](./architecture.md#4-领域模型)。

## 运行 Demo

在仓库根目录用 Node.js 20 或更新版本从源码运行。

```sh
npm install
npm run demo
```

也可以在任意目录用已发布的 npm 包运行 `npx agentmast demo`。全局安装使用 `npm install -g agentmast`，安装后的命令是 `agentmast`。
