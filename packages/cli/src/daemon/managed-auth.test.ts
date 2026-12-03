import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get as httpGet } from 'node:http';
import WebSocket from 'ws';
import { expect, it } from 'vitest';
import { OperatorCredentials } from '../codex/operator-credentials.js';
import { Bus } from './bus.js';
import { startServer } from './server.js';

it('requires an operator credential and a trusted origin for managed HTTP and WebSocket access', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-managed-auth-'));
  const credentials = new OperatorCredentials(directory);
  const token = credentials.issue();
  const bus = new Bus({ mode: 'live' });
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, token: 'hook-token', operatorCredentials: credentials }); }
  catch (error) {
    rmSync(directory, { recursive: true, force: true });
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip();
    throw error;
  }
  const url = new URL(server.url);
  const origin = server.url;
  const wsUrl = `ws://${url.host}/managed/ws`;
  const sockets: WebSocket[] = [];
  try {
    const get = (headers: Record<string, string> = {}) => fetch(`${server.url}/api/managed/state`, { headers });
    expect((await get({ origin })).status).toBe(403);
    const badHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      httpGet(`${server.url}/api/managed/state`, { headers: { origin, host: 'evil.example', 'x-agentmast-operator-token': token } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    expect(badHostStatus).toBe(421);
    expect((await get({ origin, 'x-agentmast-operator-token': 'a'.repeat(64) })).status).toBe(403);
    expect((await get({ origin: 'http://evil.example', 'x-agentmast-operator-token': token })).status).toBe(403);
    const response = await get({ origin, 'x-agentmast-operator-token': token });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ threads: [], approvals: [] });
    expect((await fetch(`${server.url}/api/managed/threads`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-agentmast-operator-token': token }, body: '{}' })).status).toBe(404);

    const badOrigin = new WebSocket(wsUrl, { origin: 'http://evil.example' });
    sockets.push(badOrigin);
    await new Promise<void>(resolve => { badOrigin.on('error', () => resolve()); });
    const invalid = new WebSocket(wsUrl, { origin });
    sockets.push(invalid);
    await new Promise<void>(resolve => invalid.once('open', () => resolve()));
    invalid.send(JSON.stringify({ type: 'authenticate', token: 'a'.repeat(64) }));
    const messages: string[] = [];
    invalid.on('message', data => messages.push(data.toString()));
    await new Promise<void>(resolve => invalid.once('close', () => resolve()));
    expect(messages).toEqual([]);

    const valid = new WebSocket(wsUrl, { origin });
    sockets.push(valid);
    await new Promise<void>(resolve => valid.once('open', () => resolve()));
    const snapshot = new Promise<string>(resolve => valid.once('message', data => resolve(data.toString())));
    valid.send(JSON.stringify({ type: 'authenticate', token }));
    expect(JSON.parse(await snapshot)).toEqual({ type: 'snapshot', threads: [], approvals: [] });
    const closed = new Promise<void>(resolve => valid.once('close', () => resolve()));
    credentials.revoke();
    expect((await get({ origin, 'x-agentmast-operator-token': token })).status).toBe(403);
    await closed;
  } finally {
    for (const socket of sockets) socket.terminate();
    server.close();
    bus.reset();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);

it('only accepts authenticated session creation with the cwd field', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-managed-create-'));
  const credentials = new OperatorCredentials(directory);
  const token = credentials.issue();
  const bus = new Bus({ mode: 'live' });
  const created: string[] = [];
  const sessions = {
    snapshot: () => ({ threads: [], approvals: [] }),
    subscribe: () => () => {}, close: async () => {},
    create: async (cwd: string) => { created.push(cwd); return { id: 'fixture', cwd, status: 'open' }; },
  } as unknown as import('../codex/shared-sessions.js').SharedSessions;
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, operatorCredentials: credentials, sharedSessions: sessions }); }
  catch (error) {
    rmSync(directory, { recursive: true, force: true });
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip();
    throw error;
  }
  try {
    const post = (body: unknown, headers: Record<string, string>) => fetch(`${server.url}/api/managed/threads`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    expect((await post({ cwd: '/tmp' }, { origin: server.url })).status).toBe(403);
    expect((await post({ cwd: '/tmp' }, { origin: 'http://evil.example', 'x-agentmast-operator-token': token })).status).toBe(403);
    expect((await post({ cwd: '/tmp', approvalPolicy: 'never' }, { origin: server.url, 'x-agentmast-operator-token': token })).status).toBe(400);
    expect(created).toEqual([]);
    expect((await post({ cwd: '/tmp' }, { origin: server.url, 'x-agentmast-operator-token': token })).status).toBe(201);
    expect(created).toEqual(['/tmp']);
  } finally { server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true }); }
}, 10_000);
