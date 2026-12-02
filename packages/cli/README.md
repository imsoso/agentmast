# AgentMast

A local session dashboard for parallel AI coding agents. Track Claude Code, Codex, ZCode, and Antigravity CLI, review supported permission requests on the web or in Telegram, and see session token usage where available.

## Try it

Requires Node.js 20 or later.

```sh
npx agentmast demo
```

The demo plays simulated sessions, permissions, and a Token Race without agent accounts or Telegram setup.

## Connect a live agent

```sh
npm install -g agentmast
agentmast install-hooks --codex
agentmast up
```

Open `/hooks` in a new Codex session to review and trust the hooks. Use `agentmast install-hooks` for Claude Code, `agentmast install-hooks --zcode` for ZCode, or `agentmast install-hooks --antigravity` for Antigravity CLI. The dashboard opens on `127.0.0.1:7788` by default.

Run `agentmast telegram setup` to pair a private bot chat for supported approvals, then restart `agentmast up`. Approval messages may contain command or path previews. When remote approval is unavailable, use the agent's own permission prompt.

Run `agentmast --help` for commands and `agentmast uninstall-hooks` with the same provider options to remove the installed hooks.
