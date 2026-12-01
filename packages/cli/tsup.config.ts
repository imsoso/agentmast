import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { bin: 'src/bin.ts', hook: 'src/hook-entry.ts' },
  format: ['esm'],
  target: 'node20',
  platform: 'node',
  clean: true,
  // bundle the workspace-only shared package into the published CLI
  noExternal: ['@agentdeck/shared'],
  banner: { js: '#!/usr/bin/env node' },
});
