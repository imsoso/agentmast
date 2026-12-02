import { EventEmitter } from 'node:events';
import { Server } from 'node:http';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { Bus } from './bus.js';
import { startServer } from './server.js';

it('keeps a no-ID ZCode request native after an identical prior call was approved and tool events were lost', async () => {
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
  function post(url: string, body: unknown) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST', url, headers: { host, 'content-type': 'application/json', 'x-agentdeck-token': token },
    });
    return new Promise<{ status: number; body?: string }>(resolve => {
      const events = new EventEmitter();
      const res = Object.assign(events, {
        status: 0, writableEnded: false,
        writeHead(status: number) { this.status = status; return this; },
        end(body?: string) { this.writableEnded = true; resolve({ status: this.status, body }); events.emit('close'); },
      });
      server.emit('request', req, res);
    });
  }

  let stop: (() => void) | undefined;
  try {
    stop = (await startServer({ bus, port: 17788, token, approvalTimeoutSec: 1 })).close;
    const fingerprint = 'a'.repeat(64);
    const tool = { id: 'call-a', fingerprint };
    const approval = { sessionId: 'session', origin: 'zcode', summary: 'Permission request', detail: { tool: 'Bash', command: 'printf test' } };
    await post('/api/events', { sessionId: 'session', kind: 'zcode', type: 'tool_pre', zcodeTool: tool });
    const pending = post('/api/approvals', { ...approval, zcodeTool: tool });
    await expect.poll(() => bus.snapshot().approvals).toHaveLength(1);
    const [first] = bus.snapshot().approvals;
    bus.decide({ approvalId: first.id, action: 'approve', by: 'web' });
    const response = await pending;
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body!)).toMatchObject({ approvalId: first.id, action: 'approve' });

    // A's PostToolUse and B's PreToolUse never arrive. B has the same arguments and no ID.
    await expect(post('/api/approvals', { ...approval, zcodeTool: { fingerprint } })).resolves.toEqual({ status: 204, body: undefined });
    expect(bus.snapshot()).toMatchObject({ approvals: [], sessions: [{ status: 'waiting_terminal' }] });
  } finally {
    bus.reset();
    stop?.();
    address.mockRestore();
    listen.mockRestore();
  }
});
