import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { expect, it, vi } from 'vitest';
import { OperatorCredentials } from '../codex/operator-credentials.js';
import { Bus } from '../daemon/bus.js';
import { startServer } from '../daemon/server.js';

it.skipIf(process.env.AGENTMAST_REAL_ZCODE_TEST !== '1')('runs real ZCode with a disposable default user config', async () => {
  const node = process.env.AGENTMAST_REAL_ZCODE_NODE;
  const cli = process.env.AGENTMAST_REAL_ZCODE_CLI;
  if (!node || !cli) throw new Error('Set AGENTMAST_REAL_ZCODE_NODE and AGENTMAST_REAL_ZCODE_CLI to absolute installed paths');
  const probe = fileURLToPath(new URL('./fixtures/real-zcode-isolation.py', import.meta.url));
  const result = await promisify(execFile)('python3', [probe, node, cli], { timeout: 20_000 });
  expect(result.stdout).toContain('real ZCode isolated config and sandbox passed');
}, 25_000);

it.skipIf(process.env.AGENTMAST_REAL_ZCODE_TEST !== '1').each(['remote', 'native'] as const)(
  'routes real ZCode TUI and hook through the daemon when %s wins', async mode => {
    const node = process.env.AGENTMAST_REAL_ZCODE_NODE;
    const cli = process.env.AGENTMAST_REAL_ZCODE_CLI;
    if (!node || !cli) throw new Error('Set AGENTMAST_REAL_ZCODE_NODE and AGENTMAST_REAL_ZCODE_CLI');
    const probe = fileURLToPath(new URL('./fixtures/real-zcode-approval.py', import.meta.url));
    const hook = fileURLToPath(new URL('../../dist/hook.js', import.meta.url));
    const state = mkdtempSync(join(tmpdir(), 'agentmast-zcode-daemon-'));
    const bus = new Bus({ mode: 'live' });
    const credentials = new OperatorCredentials(state);
    const operatorToken = credentials.issue();
    const hookToken = 'a'.repeat(64);
    const server = await startServer({ bus, port: 0, token: hookToken, operatorCredentials: credentials });
    const socket = new WebSocket(`${server.url.replace('http:', 'ws:')}/ws`, { origin: server.url });
    const messages: Array<any> = [];
    socket.on('message', data => messages.push(JSON.parse(data.toString())));
    try {
      writeFileSync(join(state, 'port'), new URL(server.url).port);
      writeFileSync(join(state, 'token'), hookToken);
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      socket.send(JSON.stringify({ type: 'hello', role: 'web', operatorToken }));
      await vi.waitFor(() => expect(messages.filter(message => message.type === 'snapshot').length).toBeGreaterThanOrEqual(2));
      const resultPromise = promisify(execFile)('python3', [probe, node, cli, hook, state, mode], { timeout: 35_000 });
      await vi.waitFor(() => expect(messages.some(message => message.type === 'approval_created')).toBe(true), { timeout: 20_000 });
      const approval = messages.find(message => message.type === 'approval_created').approval;
      expect(approval).toMatchObject({ origin: 'zcode', detail: { tool: 'Bash', command: expect.stringMatching(/^touch .*\/marker$/) } });
      expect(approval.permissionSuggestions).toBeUndefined();
      if (mode === 'remote') socket.send(JSON.stringify({ type: 'decide', decision: { approvalId: approval.id, action: 'approve' } }));
      else writeFileSync(join(state, 'approval-ready'), '');
      const result = await resultPromise;
      expect(result.stdout).toContain(`${mode}: real ZCode TUI and hook passed; no permission suggestions`);
      await vi.waitFor(() => expect(messages.some(message => message.type === 'approval_resolved')).toBe(true));
      if (mode === 'native') {
        socket.send(JSON.stringify({ type: 'decide', decision: { approvalId: approval.id, action: 'approve' } }));
        await vi.waitFor(() => expect(messages.some(message => message.type === 'toast' && message.text.includes('no longer pending'))).toBe(true));
      }
    } finally {
      socket.terminate(); server.close(); bus.reset(); rmSync(state, { recursive: true, force: true });
    }
  }, 40_000,
);
