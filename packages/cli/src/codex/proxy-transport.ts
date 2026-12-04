import { createServer, type IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import WebSocket, { WebSocketServer, type RawData } from 'ws';

const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_BUFFER_BYTES = 2 * MAX_MESSAGE_BYTES;
const MAX_CLIENTS = 16;

type Direction = 'client' | 'upstream';
export type ProxyConnection = {
  /** Return false to consume a message. The handler must not retain sensitive payloads. */
  onMessage?: (direction: Direction, data: RawData, binary: boolean) => boolean | void;
  onClose?: () => void;
  sendUpstream: (data: string) => boolean;
  sendClient: (data: string) => boolean;
  close: () => void;
};

/** A loopback-only, authenticated transport. It does not interpret or authorize RPCs. */
export async function startProxyTransport(options: {
  upstream: string;
  token: string;
  upstreamToken: string;
  onConnection?: (connection: ProxyConnection) => void;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const upstream = new URL(options.upstream);
  if (upstream.protocol !== 'ws:' || upstream.hostname !== '127.0.0.1' || !upstream.port || upstream.username || upstream.password || upstream.hash) {
    throw new Error('Codex upstream must be a loopback WebSocket');
  }
  if (!/^[a-f0-9]{64}$/.test(options.token) || !/^[a-f0-9]{64}$/.test(options.upstreamToken) || options.token === options.upstreamToken) throw new Error('Invalid proxy token');
  const expected = Buffer.from(`Bearer ${options.token}`);
  const server = createServer((_request, response) => { response.writeHead(404); response.end(); });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
  const sockets = new Set<WebSocket>();
  let port = 0;
  server.on('upgrade', (request: IncomingMessage, socket, head) => {
    const actual = Buffer.from(request.headers.authorization ?? '');
    const validToken = actual.length === expected.length && timingSafeEqual(actual, expected);
    if (!validToken || request.headers.origin || request.headers.host !== `127.0.0.1:${port}` || request.url !== '/' || wss.clients.size >= MAX_CLIENTS) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, client => wss.emit('connection', client, request));
  });
  wss.on('connection', client => {
    const remote = new WebSocket(upstream.href, { headers: { Authorization: `Bearer ${options.upstreamToken}` }, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false, handshakeTimeout: 5000 });
    sockets.add(client); sockets.add(remote);
    let closed = false;
    let queuedBytes = 0;
    const queued: Array<{ data: RawData; binary: boolean }> = [];
    const send = (target: WebSocket, data: RawData | string, binary = false): boolean => {
      const size = typeof data === 'string' ? Buffer.byteLength(data) : Buffer.isBuffer(data) ? data.length : Array.isArray(data) ? data.reduce((sum, part) => sum + part.length, 0) : data.byteLength;
      if (closed || target.readyState !== WebSocket.OPEN || size > MAX_MESSAGE_BYTES || target.bufferedAmount + size > MAX_BUFFER_BYTES) return false;
      target.send(data, { binary }, error => { if (error) stop(); });
      return true;
    };
    const connection: ProxyConnection = {
      sendUpstream: data => send(remote, data),
      sendClient: data => send(client, data),
      close: () => stop(),
    };
    const stop = () => {
      if (closed) return;
      closed = true;
      queued.length = 0;
      try { connection.onClose?.(); } catch { /* isolate observers */ }
      for (const ws of [client, remote]) { sockets.delete(ws); ws.terminate(); }
    };
    for (const ws of [client, remote]) { ws.on('error', stop); ws.on('close', stop); }
    try { options.onConnection?.(connection); } catch { stop(); return; }
    const forward = (direction: Direction, data: RawData, binary: boolean) => {
      if (closed) return;
      try { if (connection.onMessage?.(direction, data, binary) === false) return; } catch { stop(); return; }
      if (direction === 'client' && remote.readyState === WebSocket.CONNECTING) {
        const size = Buffer.isBuffer(data) ? data.length : Array.isArray(data) ? data.reduce((sum, part) => sum + part.length, 0) : data.byteLength;
        queuedBytes += size;
        if (queuedBytes > MAX_BUFFER_BYTES || queued.length >= 128) return stop();
        queued.push({ data, binary });
        return;
      }
      if (!send(direction === 'client' ? remote : client, data, binary)) stop();
    };
    client.on('message', (data, binary) => forward('client', data, binary));
    remote.on('message', (data, binary) => forward('upstream', data, binary));
    remote.once('open', () => { for (const item of queued.splice(0)) if (!send(remote, item.data, item.binary)) return stop(); queuedBytes = 0; });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Proxy listen failed');
  port = address.port;
  return {
    url: `ws://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve, reject) => {
      for (const socket of sockets) socket.terminate();
      wss.close();
      server.close(error => error ? reject(error) : resolve());
    }),
  };
}
