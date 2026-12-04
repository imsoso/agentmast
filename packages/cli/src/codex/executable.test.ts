import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, it } from 'vitest';
import { codexExecutable } from './executable.js';

it('uses an executable on PATH before the app fallback and skips non-executable entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'agentmast-codex-path-'));
  try {
    const first = join(root, 'first'); const second = join(root, 'second');
    mkdirSync(first); mkdirSync(second);
    const blocked = join(first, 'codex'); const executable = join(second, 'codex'); const fallback = join(root, 'fallback');
    writeFileSync(blocked, '', { mode: 0o600 }); writeFileSync(executable, '', { mode: 0o700 }); writeFileSync(fallback, '', { mode: 0o700 });
    expect(codexExecutable({ PATH: [first, second].join(delimiter), CODEX_APP_RUNTIME_CLI_PATH: fallback }, 'linux')).toBe(executable);
    chmodSync(executable, 0o600);
    expect(codexExecutable({ PATH: [first, second].join(delimiter), CODEX_APP_RUNTIME_CLI_PATH: fallback }, 'linux')).toBe(fallback);
    chmodSync(fallback, 0o600);
    expect(codexExecutable({ PATH: [first, second].join(delimiter), CODEX_APP_RUNTIME_CLI_PATH: fallback }, 'linux')).toBe('codex');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
