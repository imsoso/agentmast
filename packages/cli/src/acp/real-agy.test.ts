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

const run = promisify(execFile);
const probe = fileURLToPath(new URL('./fixtures/real-agy-probe.py', import.meta.url));
const entry = fileURLToPath(new URL('../../dist/bin.js', import.meta.url));

it.skipIf(process.env.AGENTMAST_REAL_AGY_TEST !== '1').each(['remote', 'native'] as const)(
  'routes a real isolated agy approval when %s wins', async mode => {
    const result = await run('python3', [probe, mode, entry], { timeout:30_000, maxBuffer:32_768 });
    expect(result.stdout).toContain(`${mode}: real ACP permission and race passed`);
  }, 35_000,
);

it.skipIf(process.env.AGENTMAST_REAL_AGY_TEST !== '1').each(['remote', 'native'] as const)('routes real agy through the real daemon when %s wins', async mode => {
  const state = mkdtempSync(join(tmpdir(), 'agentmast-real-agy-daemon-'));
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
    const probeResult = run('python3', [probe, mode, entry, state], { timeout: 30_000, maxBuffer: 32_768 });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'approval_created')).toBe(true), { timeout: 20_000 });
    const approval = messages.find(message => message.type === 'approval_created').approval;
    expect(approval.origin).toBe('antigravity');
    expect(approval.detail.context).toMatch(/touch .*\/marker/);
    if (mode === 'remote') socket.send(JSON.stringify({ type: 'decide', decision: { approvalId: approval.id, action: 'approve' } }));
    else writeFileSync(join(state, 'approval-ready'), '');
    const result = await probeResult;
    expect(result.stdout).toContain(`${mode}: real ACP permission and race passed`);
    expect(messages.filter(message => message.type === 'approval_created')).toHaveLength(1);
    expect(messages.some(message => message.type === 'approval_resolved')).toBe(true);
    if (mode === 'remote') {
      await vi.waitFor(() => expect(messages.some(message => message.type === 'session_update'
        && message.session?.kind === 'antigravity'
        && message.session?.tokens?.input > 0
        && message.session?.tokens?.output > 0
        && message.session?.lastReply === 'done')).toBe(true), { timeout: 5000 });
    }
    if (mode === 'native') {
      socket.send(JSON.stringify({ type: 'decide', decision: { approvalId: approval.id, action: 'approve' } }));
      await vi.waitFor(() => expect(messages.some(message => message.type === 'toast' && message.text.includes('no longer pending'))).toBe(true));
    }
  } finally {
    socket.terminate(); server.close(); bus.reset(); rmSync(state, { recursive: true, force: true });
  }
}, 35_000);
