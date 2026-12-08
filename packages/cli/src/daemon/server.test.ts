import { EventEmitter } from 'node:events';
import { Server } from 'node:http';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { Bus } from './bus.js';
import { startServer } from './server.js';
import type { ApprovalRouting } from './approval-routing.js';
import type { InputRequests } from './input-requests.js';

type Post = (url: string, body: unknown, headers?: Record<string, string>) => Promise<{ status: number; body?: string }>;

async function withLiveServer(test: (bus: Bus, post: Post, routing: ApprovalRouting, inputs: InputRequests) => Promise<void>, sharedSessions?: import('../codex/shared-sessions.js').SharedSessions, openCodexBridge?: () => Promise<{ url: string; token: string }>, operatorCredentials?: import('../codex/operator-credentials.js').OperatorCredentials) {
  const host = '127.0.0.1:17788';
  const token = 'test-token';
  const bus = new Bus({ mode: 'live' });
  // Exercise the actual request listener without binding a port in the test runner.
  let server: Server;
  const listen = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args: unknown[]) {
    server = this;
    (args.at(-1) as () => void)();
    return this;
  });
  const address = vi.spyOn(Server.prototype, 'address').mockReturnValue({ address: '127.0.0.1', port: 17788, family: 'IPv4' });
  function post(url: string, body: unknown, headers: Record<string, string> = {}) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url, headers: { host, 'content-type': 'application/json', 'x-agentdeck-token': token, ...headers },
    });
    return new Promise<{ status: number; body?: string }>(resolve => {
      const events = new EventEmitter();
      const res = Object.assign(events, {
        status: 0, writableEnded: false,
        setHeader() { return this; },
        writeHead(status: number) { this.status = status; return this; },
        end(body?: string) { this.writableEnded = true; resolve({ status: this.status, body }); events.emit('close'); },
      });
      server.emit('request', req, res);
    });
  }

  let stop: (() => void) | undefined;
  try {
    const server = await startServer({ bus, port: 17788, token, approvalTimeoutSec: 30, sharedSessions, openCodexBridge, operatorCredentials });
    stop = server.close;
    await test(bus, post, server.routing, server.inputs);
  } finally {
    bus.reset();
    stop?.();
    address.mockRestore();
    listen.mockRestore();
  }
}

it('only grants the Codex bridge credential to the authenticated local CLI', async () => {
  const open = vi.fn(async () => ({ url: 'ws://127.0.0.1:1234', token: 'a'.repeat(64) }));
  await withLiveServer(async (_bus, post) => {
    expect((await post('/api/codex/bridge', {}, { 'x-agentdeck-token': 'wrong' })).status).toBe(403);
    expect((await post('/api/codex/bridge', {}, { origin: 'http://127.0.0.1:17788' })).status).toBe(403);
    expect(open).not.toHaveBeenCalled();
    const response = await post('/api/codex/bridge', {});
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ url: 'ws://127.0.0.1:1234', token: 'a'.repeat(64) });
    expect(open).toHaveBeenCalledOnce();
  }, undefined, open);
});

it('keeps independent Codex activity and usage while removing only confirmed managed observations', async () => {
  const owned = new Set<string>();
  let changed = () => {};
  const managed = {
    suppressCodexHook: (id: string) => owned.has(id),
    subscribe: (listener: () => void) => { changed = listener; return () => {}; },
    close: async () => {},
  } as unknown as import('../codex/shared-sessions.js').SharedSessions;
  await withLiveServer(async (bus, post) => {
    const event = (sessionId: string, type: string, extra = {}) => post('/api/events', { sessionId, kind: 'codex', type, ...extra });
    await event('managed', 'session_start'); // May arrive before thread/start confirms ownership.
    await event('desktop', 'session_start');
    await event('desktop', 'usage', { usageMode: 'total', usage: { input: 42, output: 7 } });
    owned.add('managed');
    changed();
    await event('managed', 'usage', { usageMode: 'total', usage: { input: 999 } });
    await event('cli', 'session_start');
    await event('cli', 'usage', { usageMode: 'total', usage: { output: 12 } });
    expect(bus.snapshot().sessions).toHaveLength(2);
    expect(bus.snapshot().sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'desktop', tokens: expect.objectContaining({ input: 42, output: 7 }) }),
      expect.objectContaining({ id: 'cli', tokens: expect.objectContaining({ output: 12 }) }),
    ]));
  }, managed);
});

it('keeps a no-ID ZCode request native after an identical prior call was approved and tool events were lost', async () => {
  await withLiveServer(async (bus, post, routing) => {
    routing.setWebAvailable(true);
    const fingerprint = 'a'.repeat(64);
    const tool = { id: 'call-a', fingerprint };
    const approval = { sessionId: 'session', origin: 'zcode', summary: 'Permission request', detail: { tool: 'Bash', command: 'printf test' } };
    await post('/api/events', { sessionId: 'session', kind: 'zcode', type: 'tool_pre', zcodeTool: tool });
    const pending = post('/api/approvals', { ...approval, zcodeTool: tool });
    await expect.poll(() => bus.snapshot().approvals).toHaveLength(1);
    const [first] = bus.snapshot().approvals;
    await post('/api/events', { sessionId: 'session', kind: 'zcode', type: 'session_start' });
    expect(bus.snapshot().sessions[0]).toMatchObject({ status: 'waiting_approval', pendingApprovalIds: [first.id] });
    bus.decide({ approvalId: first.id, action: 'approve', by: 'web' });
    const response = await pending;
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body!)).toMatchObject({ approvalId: first.id, action: 'approve' });
    routing.setWebAvailable(false);
    expect(await post('/api/approvals', { ...approval, zcodeTool: tool })).toEqual(response);

    // A's PostToolUse and B's PreToolUse never arrive. B has the same arguments and no ID.
    await expect(post('/api/approvals', { ...approval, zcodeTool: { fingerprint } })).resolves.toEqual({ status: 204, body: undefined });
    expect(bus.snapshot()).toMatchObject({ approvals: [], sessions: [{ status: 'waiting_terminal' }] });
  });
});

const codexRequest = { sessionId: 'test-codex', origin: 'codex', summary: 'Permission request', detail: { tool: 'Bash' } };

it('routes a Claude Code permission to the web and defers when no receiver is available', async () => {
  await withLiveServer(async (bus, post, routing) => {
    const request = { sessionId: 'claude-fixture', origin: 'claude-code', summary: 'Claude permission', detail: { tool: 'Bash', command: 'fixture' } };
    await expect(post('/api/approvals', request)).resolves.toEqual({ status: 204, body: undefined });
    expect(bus.snapshot().sessions[0]).toMatchObject({ kind: 'claude-code', status: 'waiting_terminal' });
    routing.setWebAvailable(true);
    const pending = post('/api/approvals', request);
    await expect.poll(() => bus.snapshot().approvals).toHaveLength(1);
    const [approval] = bus.snapshot().approvals;
    expect(approval.origin).toBe('claude-code');
    expect(bus.decide({ approvalId: approval.id, action: 'reject', by: 'web' })).toBe(true);
    expect(JSON.parse((await pending).body!)).toMatchObject({ action: 'reject', by: 'web' });
  });
});

it('routes a complete Antigravity permission and rejects unsupported reply decisions', async () => {
  await withLiveServer(async (bus, post, routing) => {
    routing.setWebAvailable(true);
    const pending = post('/api/approvals', {sessionId:'acp',origin:'antigravity',summary:'Antigravity permission',detail:{tool:'execute',context:'{"command":"pwd"}'}});
    await expect.poll(() => bus.snapshot().approvals).toHaveLength(1);
    const approval = bus.snapshot().approvals[0];
    expect(approval.origin).toBe('antigravity');
    expect(bus.decide({approvalId:approval.id,action:'reply',text:'x',by:'web'})).toBe(false);
    expect(bus.decide({approvalId:approval.id,action:'approve',by:'web'})).toBe(true);
    expect(JSON.parse((await pending).body!)).toMatchObject({action:'approve'});
  });
});

it('preserves only a valid upstream permission update and returns the selected identifier', async () => {
  const { permissionSuggestions } = await import('../adapters/permission-suggestions.js');
  const { nativePermissionOutput } = await import('../adapters/native-approval.js');
  const update = {type:'addRules',rules:[{toolName:'Bash',ruleContent:'npm test:*'}],behavior:'allow',destination:'session'};
  const [suggestion] = permissionSuggestions([update]);
  await withLiveServer(async (bus, post, routing) => {
    routing.setWebAvailable(true);
    const pending = post('/api/approvals', {sessionId:'claude',origin:'claude-code',summary:'Permission',detail:{tool:'Bash',command:'npm test'},permissionSuggestions:[suggestion,{...suggestion,display:'{}'}]});
    await expect.poll(() => bus.snapshot().approvals).toHaveLength(1);
    const approval = bus.snapshot().approvals[0];
    expect(approval.permissionSuggestions).toEqual([suggestion]);
    const headers = {'x-agentmast-operator-token':'operator',origin:'http://127.0.0.1:17788'};
    expect((await post(`/api/approvals/${approval.id}/decide`, {action:'approve',suggestionId:'0'.repeat(64)}, headers)).status).toBe(404);
    expect((await post(`/api/approvals/${approval.id}/decide`, {action:'approve',suggestionId:suggestion.id}, headers)).status).toBe(200);
    const response = JSON.parse((await pending).body!);
    expect(nativePermissionOutput(response,{permission_suggestions:[update]})).toEqual({hookSpecificOutput:{hookEventName:'PermissionRequest',decision:{behavior:'allow',updatedPermissions:[update]}}});
  }, undefined, undefined, {verify:(token: unknown) => token === 'operator'} as unknown as import('../codex/operator-credentials.js').OperatorCredentials);
});

it('returns to the native prompt without creating a remote approval when no receiver is available', async () => {
  await withLiveServer(async (bus, post) => {
    await expect(post('/api/approvals', codexRequest)).resolves.toEqual({ status: 204, body: undefined });
    expect(bus.snapshot()).toMatchObject({ approvals: [], sessions: [{ status: 'waiting_terminal' }] });
  });
});

it('accepts a delivered Telegram-only approval and releases a failed delivery', async () => {
  await withLiveServer(async (bus, post, routing) => {
    routing.setTelegramAvailable(true);
    const delivered = post('/api/approvals', codexRequest);
    await expect.poll(() => bus.snapshot().approvals).toHaveLength(1);
    const [first] = bus.snapshot().approvals;
    routing.telegramDelivery(first.id, true);
    bus.decide({ approvalId: first.id, action: 'approve', by: 'telegram' });
    expect(JSON.parse((await delivered).body!)).toMatchObject({ action: 'approve', by: 'telegram' });

    const failed = post('/api/approvals', codexRequest);
    await expect.poll(() => bus.snapshot().approvals).toHaveLength(1);
    routing.telegramDelivery(bus.snapshot().approvals[0].id, false);
    await expect(failed).resolves.toEqual({ status: 204, body: undefined });
    expect(bus.snapshot()).toMatchObject({ approvals: [], sessions: [{ status: 'waiting_terminal' }] });
  });
});

it('keeps a pending web approval during a refresh and returns it to Codex after the last tab disconnects', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    await withLiveServer(async (bus, post, routing) => {
      routing.setWebAvailable(true);
      const answer = post('/api/approvals', codexRequest);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(bus.snapshot().approvals).toHaveLength(1);
      routing.setWebAvailable(false);
      await vi.advanceTimersByTimeAsync(2000);
      routing.setWebAvailable(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(bus.snapshot().approvals).toHaveLength(1);
      routing.setWebAvailable(false);
      await vi.advanceTimersByTimeAsync(3000);
      await expect(answer).resolves.toEqual({ status: 204, body: undefined });
      expect(bus.snapshot().sessions[0].status).toBe('waiting_terminal');
    });
  } finally {
    vi.useRealTimers();
  }
});

it('bounds Telegram-only delivery and falls back if an already delivered card loses its callback channel', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    await withLiveServer(async (bus, post, routing) => {
      routing.setTelegramAvailable(true);
      const slow = post('/api/approvals', codexRequest);
      await new Promise<void>(resolve => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(5000);
      await expect(slow).resolves.toMatchObject({ status: 204 });

      const delivered = post('/api/approvals', codexRequest);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(bus.snapshot().approvals).toHaveLength(1);
      routing.telegramDelivery(bus.snapshot().approvals[0].id, true);
      await vi.advanceTimersByTimeAsync(6000);
      expect(bus.snapshot().approvals).toHaveLength(1);
      routing.setTelegramAvailable(false);
      await expect(delivered).resolves.toMatchObject({ status: 204 });
    });
  } finally {
    vi.useRealTimers();
  }
});

it('creates ZCode cards for work and keeps their state when switching between conversations', async () => {
  await withLiveServer(async (bus, post) => {
    const event = (sessionId: string, type: string, ts: number) => post('/api/events', { sessionId, type, ts, cwd: '/same-project', kind: 'zcode' });
    await expect(event('a', 'session_start', 1)).resolves.toMatchObject({ status: 202 });
    await event('b', 'session_start', 2);
    expect(bus.snapshot().sessions).toEqual([]);

    await event('a', 'prompt', 3);
    await event('a', 'stop', 4);
    bus.ingest({ sessionId: 'a', kind: 'zcode', type: 'usage', ts: 5, usageMode: 'total', usage: { output: 12 } });
    await event('b', 'session_start', 6);
    await event('a', 'session_start', 7);
    expect(bus.snapshot().sessions).toMatchObject([{ id: 'a', status: 'turn_done', lastEventAt: 4, tokens: { output: 12 } }]);

    await event('b', 'tool_pre', 8);
    await event('a', 'prompt', 9);
    expect(bus.snapshot().sessions).toMatchObject([{ id: 'a', status: 'running', tokens: { output: 12 } }, { id: 'b', status: 'running' }]);

    await post('/api/events', { kind: 'antigravity', type: 'session_start', sessionId: 'agy', ts: 10 });
    expect(bus.snapshot().sessions.at(-1)).toMatchObject({ id: 'agy', status: 'idle' });
  });
});


it('deduplicates question hooks, returns answers to all waiters and refuses replay', async () => {
  await withLiveServer(async (bus, post, _routing, inputs) => {
    inputs.setWebAvailable(true);
    bus.ingest({ sessionId: 'session', kind: 'claude-code', type: 'tool_pre', ts: Date.now() });
    const body = { sessionId: 'session', callId: 'call', questions: [{ question: 'Example?', header: 'Example', options: [], multiSelect: false }] };
    const first = post('/api/input-requests', body);
    const second = post('/api/input-requests', body);
    await vi.waitFor(() => expect(inputs.list()).toHaveLength(1));
    expect(inputs.resolve(inputs.list()[0].id, ['answer'])).toBe(true);
    const replies = await Promise.all([first, second]);
    expect(replies.map(reply => reply.status)).toEqual([200, 200]);
    expect(replies.map(reply => JSON.parse(reply.body!))).toEqual([{ answers: ['answer'] }, { answers: ['answer'] }]);
    expect((await post('/api/input-requests', body)).status).toBe(204);
  });
});

it('leaves questions to the native client without a capable receiver', async () => {
  await withLiveServer(async (_bus, post) => {
    const body = { sessionId: 'session', callId: 'call', questions: [{ question: 'Example?', header: 'Example', options: [], multiSelect: false }] };
    expect((await post('/api/input-requests', body)).status).toBe(204);
    expect((await post('/api/input-requests', { ...body, callId: '' })).status).toBe(400);
  });
});


it('returns a pending question to the native client when its session ends', async () => {
  await withLiveServer(async (bus, post, _routing, inputs) => {
    inputs.setWebAvailable(true);
    bus.ingest({ sessionId: 'session', kind: 'claude-code', type: 'tool_pre', ts: Date.now() });
    const waiting = post('/api/input-requests', { sessionId: 'session', callId: 'call', questions: [{ question: 'Example?', header: 'Example', options: [], multiSelect: false }] });
    await vi.waitFor(() => expect(inputs.list()).toHaveLength(1));
    bus.ingest({ sessionId: 'session', kind: 'claude-code', type: 'session_end', ts: Date.now() });
    expect((await waiting).status).toBe(204);
    expect(inputs.list()).toEqual([]);
  });
});

it('returns 400 for malformed static URLs, sets security headers, and validates /api/events', async ({ skip }) => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Bus } = await import('./bus.js');
  const { startServer } = await import('./server.js');
  const webDir = mkdtempSync(join(tmpdir(), 'agentmast-webdir-'));
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><html></html>');
  const bus = new Bus({ mode: 'live' });
  let srv: Awaited<ReturnType<typeof startServer>>;
  try { srv = await startServer({ bus, port: 0, token: 'hook-token', webDir }); }
  catch (err) { rmSync(webDir, { recursive: true, force: true }); if ((err as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw err; }
  try {
    const malformed = await fetch(`${srv.url}/%E0%A4%A`);
    expect(malformed.status).toBe(400);
    const home = await fetch(`${srv.url}/`);
    expect(home.status).toBe(200);
    expect(home.headers.get('x-frame-options')).toBe('DENY');
    expect(home.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(home.headers.get('x-content-type-options')).toBe('nosniff');
    const badEvent = await fetch(`${srv.url}/api/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agentdeck-token': 'hook-token' },
      body: JSON.stringify({ sessionId: 's', type: 'unknown_type' }),
    });
    expect(badEvent.status).toBe(400);
  } finally {
    srv.close();
    bus.reset();
    rmSync(webDir, { recursive: true, force: true });
  }
});
