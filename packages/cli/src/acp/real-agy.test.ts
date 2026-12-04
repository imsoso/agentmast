import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const probe = fileURLToPath(new URL('./fixtures/real-agy-probe.py', import.meta.url));
const entry = fileURLToPath(new URL('../../dist/bin.js', import.meta.url));

it.skipIf(process.env.AGENTMAST_REAL_AGY_TEST !== '1').each(['remote', 'native'] as const)(
  'routes a real isolated agy approval when %s wins', async mode => {
    const result = await run('python3', [probe, mode, entry], { timeout:30_000, maxBuffer:32_768 });
    expect(result.stdout).toContain(`${mode}: real ACP permission and race passed`);
  }, 35_000,
);
