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
