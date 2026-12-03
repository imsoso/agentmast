# AgentMast Project Guide

AgentMast is a Node.js 20+ TypeScript ESM monorepo. Run commands below from the repository root.

## Repository map

- `packages/shared` (`@agentdeck/shared`): shared domain types, state machine, and utilities. It is private and bundled into the CLI.
- `packages/cli` (`agentmast`): CLI, daemon, provider hooks, transcript readers, and Telegram integration. Its build produces `dist/bin.js` and the lightweight `dist/hook.js`.
- `packages/web` (`@agentdeck/web`): React dashboard, built with Vite, Tailwind, and Motion. Its build is copied into the CLI package.
- `docs/`: product, architecture, decisions, roadmap, and handoff documents; see `docs/README.md`.

The product and published CLI are named AgentMast / `agentmast`; some internal packages and state paths retain the `agentdeck` name.

## Development and verification

- `npm install` — install workspace dependencies.
- `npm run typecheck` — check all workspaces.
- `npm test` — run workspace tests (Vitest in shared and CLI).
- `npm run build` — build the web dashboard, then bundle the CLI and copy the web assets.
- `npm run dev:web` — run the Vite development server.
- `npm run dev:daemon` — run the CLI's watched, looping **demo** mode, not the live daemon.
- `npm run demo` — build and launch the demo. For a live source build, use `node packages/cli/dist/bin.js up` after building.

Choose focused tests for the affected behavior, then run the checks appropriate to the change. Keep shared types, daemon behavior, and dashboard consumers consistent; update relevant documentation when the behavior or contract changes. Consult `docs/architecture.md` and `docs/decisions.md` for context, but verify details against current code and tests because some design sections describe planned behavior.

## Local state and integration safety

- Live mode uses `~/.agentdeck` by default. For integration tests, use a temporary `AGENTDECK_STATE_DIR`, an available loopback port, and no Telegram configuration; do not disturb an existing daemon, login, or installed hooks.
- Hook payloads, transcripts, tokens, and Telegram configuration can contain private data. Use synthetic or sanitized fixtures and avoid printing or committing real contents.
- Do not commit runtime state, dependencies, or build output (`.agentdeck/`, `node_modules/`, and `dist/`).
