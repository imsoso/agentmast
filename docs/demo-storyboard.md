# 30 秒演示视频：分镜 + 录制指南 + 发布文案

## 1. 设计原则

- **前 2 秒必须有钩子**：信息流里观众平均只停留 1.5 秒。开场直接上「4 个 Agent 在跑」的画面和一行大字，不放 logo 片头。
- **一镜一卖点**：多会话看板 → 手机审批 → Token 赛跑，三个卖点按顺序出现，不叠在一起。
- **因果要同框**：手机点 Approve 的那一刻，桌面卡片同时变绿，用画中画让两者出现在同一画面。
- **静音也能看懂**：每一段都有中文大字幕；英文版换一套字幕即可。
- **数据诚实**：用 measured 数据录正式版；如果用 simulated，画面角标要可见。

## 2. 画面布局（1920×1080）

```
┌───────────────────────────────────────────────────────────────┐
│ ▣ AgentDeck   ● 2 running  ● 2 waiting  ✓ 0 done    DEMO/LIVE │ ← Header 64px
├──────────────────────────────────────┬────────────────────────┤
│  ┌───────────┐  ┌───────────┐        │  Token race             │
│  │ api-      │  │ billing-  │        │  Full context ████████▌ │
│  │ refactor  │  │ tests  🟠 │        │  Trimmed      █▌        │
│  └───────────┘  └───────────┘        │        −XX%             │
│  ┌───────────┐  ┌───────────┐        ├────────────────────────┤
│  │ web-      │  │ docs-     │        │  📱 Telegram 画中画      │
│  │ dash   🟠 │  │ i18n      │        │  （模拟手机或真机镜像）    │
│  └───────────┘  └───────────┘        │                        │
└──────────────────────────────────────┴────────────────────────┘
          左 62%：2×2 会话卡                右 38%
```

## 3. 分镜表

| # | 时间 | 画面 | 镜头 | 字幕（中 / 英） | 音效 |
|---|---|---|---|---|---|
| 1 | 0.0–3.0s | 4 张卡全部 Running，绿灯呼吸，命令行文字不断滚动，token 数持续上涨 | 全景，轻微推近（105%） | **4 个 AI 同时写代码** / *4 coding agents, one screen* | 轻快底鼓开始 |
| 2 | 3.0–7.0s | 3.5s 卡 #2 变琥珀色并抖动：`git push --force origin main`，标 HIGH；4.5s 卡 #3 变黄：`Edit .env`；Header 显示「2 waiting」 | 镜头推到左上两张卡（120%） | **卡住了？不用回电脑** / *Stuck on approval? Stay away from your desk.* | 提示音「叮」×2 |
| 3 | 7.0–12.0s | 右下手机放大占画面 40%：Telegram 卡片弹出 → 手指点 ✅ Approve → 卡片改写为「已通过 · 1.8s」；同一画面里桌面卡 #2 变回绿色 | 画中画放大，桌面保持可见 | **手机一键放行** / *One tap from your phone.* | 点击声 + 成功音 |
| 4 | 12.0–16.0s | 卡 #3 点 💬 Reply → 输入「别动 .env，改 .env.example」→ 桌面卡 #3 动作变为 `Edit .env.example`，回到 Running | 手机和卡 #3 左右并排 | **或者直接告诉它怎么改** / *Or just tell it what to do instead.* | 打字声 |
| 5 | 16.0–26.0s | 镜头移到右侧 Token race：两条进度条同时增长，数字滚动；Full context 超过 80% 后变红抖动，出现「near rate limit」；Trimmed 停在约 10%；26s 弹出 **−XX%** | 推近右侧面板（130%） | **同样的任务，少用 XX% 的 token** / *Same task. XX% fewer tokens.* | 节奏加快，数字跳动音效 |
| 6 | 26.0–30.0s | 拉回全景：4 张卡依次 ✓ Done → 渐变出片尾：`npx agentdeck-local demo`、GitHub 地址、「承接 AI 自动化定制」+ 联系方式 | 全景 → 片尾卡 | **开源 · 本地运行 · 一条命令** / *Open source. Local. One command.* | 收尾音 |

> 字幕和文案里的 −XX% 是占位。正式版必须换成 `agentdeck bench` 实测的**费用口径**（`cost_usd`）数字，见 [architecture.md §6.5](./architecture.md#65-token-统计)。全量组会大量命中缓存，按费用算的比例可能明显低于按 token 算的；如果标题用 token 口径，字幕必须写明「上下文 token」，并在 README 同时公开费用口径的数字。
>
> 第 5 镜的画面标签：赛跑条默认显示费用（USD），角标显示 `measured · cost`；展开后可以看到四个 token 分项。

## 4. 剧本时间轴（对应 `scenarios/video.ts`）

| t(s) | 步骤 |
|---|---|
| 0.0–0.5 | 4 个会话依次 `session_start` + `prompt` |
| 0.6–26 | 后台持续产生 `tool_pre` + `usage`（各会话节奏不同，避免机械感） |
| 3.5 | `approval`：s2，`git push --force origin main`，high |
| 4.5 | `approval`：s3，`Edit .env`，medium |
| 9.5 | `decide`：approve（via Telegram） |
| 13.0 | `decide`：reply「别动 .env，改 .env.example」 |
| 14.0 | s3 `tool_pre` Edit `.env.example` |
| 16.0 | `tokenRace`，持续 9.5 秒 |
| 26–28 | 4 个会话依次 `stop` → `session_end` |

## 5. 录制指南

### 准备
- 浏览器：Chrome 无痕窗口，隐藏书签栏，窗口 1920×1080，页面缩放 110–125%，保证手机上看字也清楚。
- 系统：开启勿扰模式，隐藏 Dock 和菜单栏，桌面背景用纯黑。
- 启动：`npx agentdeck-local demo --delay 3`，按 R 可以随时从头重播。

### 两种手机画面方案
| 方案 | 做法 | 适用 |
|---|---|---|
| A 模拟手机（推荐首版） | 网页内置 PhoneMock，按 P 切换显示，和剧本完全同步 | README GIF、快速出片 |
| B 真机实录 | `agentdeck up` + 真实 Telegram，用 QuickTime 镜像 iPhone 屏幕，后期叠成画中画 | 正式视频，可信度最高 |

建议正式视频以 A 为主体，在第 3 镜插 1–2 秒 B 的真机画面，证明链路是真的。**真机片段固定录卡 #2（Claude Code，`git push --force`）**，不录卡 #3（Codex 走的是 beta 的 PTY 包装器，实录翻车风险高）。

### 后期
- 剪映 / CapCut：60fps 录制，导出 1080p、30fps；竖版（即刻、小红书）另裁一版 1080×1350，裁法是上半部分放看板、下半部分放手机。
- 字幕：思源黑体 Heavy，白字黑描边，放在画面安全区内。
- 封面帧：取第 5 镜 −XX% 弹出的那一帧，叠大字「手机审批 AI + 省 XX% token」。
- GIF（README 用）：录 12 秒的循环（2→3→5 镜），宽 1200px，控制在 8MB 以内。

## 6. 发布文案草稿

**X（英文）**
> I run 4 coding agents in parallel. When one gets stuck on a risky command, my phone buzzes — one tap and it continues.
> Plus a side-by-side token race: same task, XX% fewer tokens with trimmed context.
> Open source, runs locally: `npx agentdeck-local demo`
> 🔗 github.com/<you>/agentdeck

**即刻（中文）**
> 做了个小工具 AgentDeck：同时开 4 个 Claude Code / Codex，谁卡住了一眼看到；遇到 `git push --force` 这种危险操作，Telegram 推给我，手机一点就放行，也能直接回一句「别这么改」。
> 右边是同一个任务全量上下文和裁剪上下文的 token 赛跑，实测省了 XX%。
> 开源、纯本地运行，`npx agentdeck-local demo` 一条命令就能看效果。也接 AI 自动化定制，欢迎私信。
