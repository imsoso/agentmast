# Contributing to AgentMast

Thank you for your interest in contributing to AgentMast!

## Requirements

- Node.js 20 or later
- npm (workspaces are managed at the repository root)

## Workspace layout

- `packages/shared` (`@agentdeck/shared`): shared domain types, session state machine, and utilities.
- `packages/cli` (`agentmast`): CLI entrypoint, local HTTP/WebSocket daemon, provider hooks, Codex/ACP bridges, transcript usage collectors, and Telegram integration.
- `packages/web` (`@agentdeck/web`): React + Vite + Tailwind v4 dashboard, bundled into `packages/cli/dist/web`.

## Local development

```sh
npm install
npm run typecheck
npm test
npm run build
```

To try the built-in demo from a local build:

```sh
npm run demo
```

To run the live daemon from a source build:

```sh
node packages/cli/dist/bin.js up
```

## Testing guidelines

- Keep unit and integration tests isolated using a temporary `AGENTDECK_STATE_DIR`, loopback ports, and synthetic fixtures/credentials.
- Never read or commit real `~/.agentdeck` state, hook payloads, transcripts, or Telegram tokens.
- Run `npm run typecheck`, `npm test`, and `npm run build` before opening a pull request.
