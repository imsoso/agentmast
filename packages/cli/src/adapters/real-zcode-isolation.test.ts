import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it.skipIf(process.env.AGENTMAST_REAL_ZCODE_TEST !== '1')('runs real ZCode with a disposable default user config', async () => {
  const node = process.env.AGENTMAST_REAL_ZCODE_NODE;
  const cli = process.env.AGENTMAST_REAL_ZCODE_CLI;
  if (!node || !cli) throw new Error('Set AGENTMAST_REAL_ZCODE_NODE and AGENTMAST_REAL_ZCODE_CLI to absolute installed paths');
  const probe = fileURLToPath(new URL('./fixtures/real-zcode-isolation.py', import.meta.url));
  const result = await promisify(execFile)('python3', [probe, node, cli], { timeout: 20_000 });
  expect(result.stdout).toContain('real ZCode isolated config and sandbox passed');
}, 25_000);
