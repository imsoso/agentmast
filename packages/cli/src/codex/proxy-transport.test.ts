import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { expect, it } from 'vitest';
import { startProxyTransport } from './proxy-transport.js';

const token = 'a'.repeat(64);
const upstreamToken = 'b'.repeat(64);

it('accepts only an authenticated native client and relays both directions without exposing the token upstream', async ({ skip }) => {
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  try { await once(upstream, 'listening'); } catch (error) { upstream.close(); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const proxy = await startProxyTransport({ upstream: `ws://127.0.0.1:${address.port}`, token, upstreamToken });
  const clients: WebSocket[] = [];
  try {
    for (const headers of [{}, { Authorization: `Bearer ${token}`, Origin: 'http://evil.example' }]) {
      const invalid = new WebSocket(proxy.url, { headers }); clients.push(invalid);
      invalid.on('error', () => {});
      await new Promise<void>(resolve => invalid.once('close', () => resolve()));
    }
    expect(upstream.clients.size).toBe(0);
    const accepted = once(upstream, 'connection');
    const client = new WebSocket(proxy.url, { headers: { Authorization: `Bearer ${token}` } }); clients.push(client);
    await once(client, 'open');
    const [server, request] = await accepted as [WebSocket, import('node:http').IncomingMessage];
    expect(request.headers.authorization).toBe(`Bearer ${upstreamToken}`);
    const upstreamMessage = once(server, 'message');
    client.send('{"method":"initialize"}');
    expect(String((await upstreamMessage)[0])).toBe('{"method":"initialize"}');
    const clientMessage = once(client, 'message');
    server.send('{"id":1,"result":{}}');
    expect(String((await clientMessage)[0])).toBe('{"id":1,"result":{}}');
    const closed = once(server, 'close');
    client.terminate();
    await closed;
  } finally {
    for (const client of clients) client.terminate();
    await proxy.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
}, 10_000);

it('rejects unsafe upstream addresses and credentials before listening', async () => {
  await expect(startProxyTransport({ upstream: 'ws://example.com:1234', token, upstreamToken })).rejects.toThrow('loopback');
  await expect(startProxyTransport({ upstream: 'ws://127.0.0.1:1234', token: 'bad', upstreamToken })).rejects.toThrow('token');
  await expect(startProxyTransport({ upstream: 'ws://127.0.0.1:1234', token, upstreamToken: token })).rejects.toThrow('token');
});

it('arbitrates terminal and remote decisions on the actual proxy connection', async ({ skip }) => {
  const { attachCommandArbitration } = await import('./proxy-command-arbitration.js');
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  try { await once(upstream, 'listening'); } catch (error) { upstream.close(); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  let resolveApproval!: (value: { id: string; contextHash: string }) => void;
  let nextApproval = new Promise<{ id: string; contextHash: string }>(resolve => { resolveApproval = resolve; });
  let arbitration: ReturnType<typeof attachCommandArbitration> | undefined;
  const proxy = await startProxyTransport({ upstream: `ws://127.0.0.1:${address.port}`, token, upstreamToken, onConnection: connection => {
    arbitration = attachCommandArbitration(connection, { publish: approval => resolveApproval(approval), changed: () => {} });
  } });
  const accepted = once(upstream, 'connection');
  const client = new WebSocket(proxy.url, { headers: { Authorization: `Bearer ${token}` } });
  try {
    await once(client, 'open');
    const [server] = await accepted as [WebSocket];
    const received: unknown[] = [];
    server.on('message', data => received.push(JSON.parse(String(data))));
    const params = { threadId: 'thread', turnId: 'turn', itemId: 'item', kind: 'command', command: 'pwd', cwd: '/workspace', availableDecisions: ['accept', 'decline'] };
    const prompt = once(client, 'message');
    server.send(JSON.stringify({ id: 1, method: 'item/commandExecution/requestApproval', params }));
    const approval = await nextApproval;
    expect(JSON.parse(String((await prompt)[0])).id).toBe(1);
    expect(arbitration!.decide(approval.id, 'accept', approval.contextHash)).toBe('submitted');
    client.send(JSON.stringify({ id: 1, result: { decision: 'decline' } }));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(received).toEqual([{ id: 1, result: { decision: 'accept' } }]);
    nextApproval = new Promise(resolve => { resolveApproval = resolve; });
    const secondPrompt = once(client, 'message');
    server.send(JSON.stringify({ id: 2, method: 'item/commandExecution/requestApproval', params }));
    const second = await nextApproval;
    await secondPrompt;
    client.send(JSON.stringify({ id: 2, result: { decision: 'decline' } }));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(arbitration!.decide(second.id, 'accept', second.contextHash)).toBe('submitting');
    expect(received).toEqual([{ id: 1, result: { decision: 'accept' } }, { id: 2, result: { decision: 'decline' } }]);
  } finally {
    client.terminate();
    await proxy.close();
    await new Promise<void>(resolve => upstream.close(() => resolve()));
  }
}, 10_000);
