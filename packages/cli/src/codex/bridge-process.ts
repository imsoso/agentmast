import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { startProxyTransport } from './proxy-transport.js';
import type { ProxyTelegramSessions } from './proxy-telegram-sessions.js';

async function stopChild(child: ChildProcessWithoutNullStreams, exited: Promise<void>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  let timer: NodeJS.Timeout | undefined;
  try {
    const stopped = await Promise.race([exited.then(() => true), new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 2000).unref(); })]);
    if (!stopped) { child.kill('SIGKILL'); await exited; }
  } finally { clearTimeout(timer); }
}

/** Owns the app-server and its in-path proxy; no existing Codex process is modified. */
export class BridgeProcess {
  private closing?: Promise<void>;
  get closed(): boolean { return this.closing !== undefined || this.child.exitCode !== null || this.child.signalCode !== null; }
  private constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly proxy: Awaited<ReturnType<typeof startProxyTransport>>,
    readonly url: string,
    readonly token: string,
    private readonly exited: Promise<void>,
  ) {}

  static async start(sessions: ProxyTelegramSessions, executable = 'codex'): Promise<BridgeProcess> {
    const token = randomBytes(32).toString('hex');
    const upstreamToken = randomBytes(32).toString('hex');
    const hash = createHash('sha256').update(upstreamToken).digest('hex');
    const child = spawn(executable, ['app-server', '--listen', 'ws://127.0.0.1:0', '--ws-auth', 'capability-token', '--ws-token-sha256', hash], {
      env: { ...process.env, RUST_LOG: 'info' }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const exited = new Promise<void>(resolve => child.once('close', () => resolve()));
    child.stdin.end();
    // Error listeners remain installed after startup. Upstream diagnostics may contain private data.
    child.on('error', () => {});
    const readAddress = new Promise<string>((resolve, reject) => {
      const buffers = new Map<string, string>();
      let done = false;
      const timer = setTimeout(() => finish(new Error('Codex app-server startup timed out')), 10_000).unref();
      const finish = (error?: Error, address?: string) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(address!);
      };
      const receive = (stream: string, chunk: Buffer) => {
        if (done) return;
        const buffer = ((buffers.get(stream) ?? '') + chunk.toString('utf8')).slice(-65536);
        buffers.set(stream, buffer);
        const match = /(?:^|\n)[ \t]*listening on: ws:\/\/127\.0\.0\.1:(\d+)\r?\n/.exec(buffer);
        if (!match) return;
        const port = Number(match[1]);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return finish(new Error('Invalid Codex app-server address'));
        finish(undefined, `ws://127.0.0.1:${port}`);
      };
      child.stdout.on('data', (chunk: Buffer) => receive('stdout', chunk));
      child.stderr.on('data', (chunk: Buffer) => receive('stderr', chunk));
      child.once('error', () => finish(new Error('Codex app-server failed to start')));
      child.once('close', () => finish(new Error('Codex app-server exited during startup')));
    });
    try {
      const upstream = await readAddress;
      const proxy = await startProxyTransport({ upstream, token, upstreamToken, onConnection: connection => sessions.attach(connection) });
      if (child.exitCode !== null || child.signalCode !== null) { await proxy.close(); throw new Error('Codex app-server exited during startup'); }
      const bridge = new BridgeProcess(child, proxy, proxy.url, token, exited);
      void exited.then(() => bridge.close()).catch(() => {});
      return bridge;
    } catch (error) {
      await stopChild(child, exited);
      throw error;
    }
  }

  close(): Promise<void> {
    this.closing ??= this.stop();
    return this.closing;
  }

  private async stop(): Promise<void> {
    await this.proxy.close();
    await stopChild(this.child, this.exited);
  }
}
