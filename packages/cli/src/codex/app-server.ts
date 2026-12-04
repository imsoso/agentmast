import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { isAbsolute, resolve } from 'node:path';

// The daemon exposes only explicitly allowed operations through its session manager;
// raw JSON-RPC is never accepted from external clients.
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_PENDING = 128;
const REQUEST_TIMEOUT_MS = 15_000;

export class CodexProcessStillRunningError extends Error {}

type RpcId = string | number;
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
type ServerRequest = { id: RpcId; method: string; params: unknown };

export class CodexAppServer {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly decoder = new StringDecoder('utf8');
  private readonly pending = new Map<number, Pending>();
  private readonly incoming = new Set<string>();
  private readonly exited: Promise<void>;
  private buffer = '';
  private nextId = 0;
  private closed = false;
  private initialized = false;
  private verifiedExperimentalProtocol = false;
  private verifiedExtendedFiles = false;
  get supportsExtendedFileApprovals(): boolean { return this.verifiedExtendedFiles; }
  get supportsBlockingQuestions(): boolean { return this.verifiedExperimentalProtocol; }
  get supportsFileApprovals(): boolean { return this.verifiedExperimentalProtocol; }
  get supportsPermissionApprovals(): boolean { return this.verifiedExperimentalProtocol; }
  get supportsPermissionSession(): boolean { return this.verifiedExtendedFiles; }
  private onRequest?: (request: ServerRequest) => void;
  private onNotification?: (method: string, params: unknown) => void;
  private constructor(executable: string, codexHome: string) {
    this.child = spawn(executable, ['app-server', '--stdio'], {
      env: { ...process.env, CODEX_HOME: codexHome }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.exited = new Promise(resolveExit => this.child.once('close', () => resolveExit()));
    // Upstream stderr may contain user data. Drain it without recording it.
    this.child.stderr.resume();
    this.child.stdout.on('data', (data: Buffer) => this.receive(data));
    this.child.on('error', () => this.fail('Codex app-server failed to start'));
    this.child.on('close', () => this.fail('Codex app-server exited'));
    this.child.stdin.on('error', () => this.fail('Codex app-server input closed'));
  }

  static async start(options: { executable?: string; codexHome: string; experimental?: boolean }): Promise<CodexAppServer> {
    if (!options.codexHome || !isAbsolute(options.codexHome)) throw new Error('An absolute Codex home is required');
    const client = new CodexAppServer(options.executable ?? 'codex', resolve(options.codexHome));
    try {
      const result = await client.request('initialize', {
        clientInfo: { name: 'agentmast', title: 'AgentMast', version: '0.1.1' },
        capabilities: options.experimental ? { experimentalApi: true, requestAttestation: false } : null,
      });
      if (!result || typeof result !== 'object' || typeof (result as Record<string, unknown>).codexHome !== 'string'
        || resolve((result as { codexHome: string }).codexHome) !== resolve(options.codexHome)) {
        throw new Error('Codex app-server did not confirm its isolated home');
      }
      const userAgent = (result as Record<string, unknown>).userAgent;
      client.verifiedExperimentalProtocol = options.experimental === true && typeof userAgent === 'string'
        && /(?:^|[^a-zA-Z0-9.-])(?:0\.171\.0-alpha\.13\.2|0\.173\.0-alpha\.4\.1)(?:$|[^a-zA-Z0-9.-])/.test(userAgent);
      client.verifiedExtendedFiles = options.experimental === true && typeof userAgent === 'string'
        && /(?:^|[^a-zA-Z0-9.-])0\.173\.0-alpha\.4\.1(?:$|[^a-zA-Z0-9.-])/.test(userAgent);
      client.send({ method: 'initialized' });
      client.initialized = true;
      return client;
    } catch (error) {
      await client.shutdown();
      throw error;
    }
  }

  setHandlers(handlers: { request: (request: ServerRequest) => void; notification: (method: string, params: unknown) => void }) {
    this.onRequest = handlers.request;
    this.onNotification = handlers.notification;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('Codex app-server is closed'));
    if (!this.initialized && method !== 'initialize') return Promise.reject(new Error('Codex app-server is not initialized'));
    if (this.pending.size >= MAX_PENDING) return Promise.reject(new Error('Too many pending Codex requests'));
    const id = ++this.nextId;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex app-server request timed out'));
        // A timed-out request can still have taken effect upstream.
        this.close();
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolvePromise, reject, timer });
      try { this.send({ id, method, params }); } catch { this.fail('Codex app-server write failed'); }
    });
  }

  respond(id: RpcId, result: unknown): void {
    const key = JSON.stringify(id);
    if (!this.incoming.delete(key)) throw new Error('Unknown or already answered Codex request');
    try { this.send({ id, result }); } catch { this.fail('Codex app-server write failed'); throw new Error('Codex app-server write failed'); }
  }

  onExit(listener: () => void): void { void this.exited.then(listener); }

  close(): void { this.fail('Codex app-server closed'); }

  /** Never release a writer lock until this completes successfully. */
  async shutdown(graceMs = 2000): Promise<void> {
    if (!Number.isSafeInteger(graceMs) || graceMs < 1 || graceMs > 30_000) throw new Error('Invalid shutdown timeout');
    this.close();
    if (await this.waitForExit(graceMs)) return;
    try { this.child.kill('SIGKILL'); } catch { /* retain ownership unless exit is confirmed */ }
    if (!await this.waitForExit(graceMs)) throw new CodexProcessStillRunningError('Could not confirm Codex app-server exit');
  }

  private async waitForExit(timeoutMs: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([this.exited.then(() => true), new Promise<false>(resolveTimeout => {
        timer = setTimeout(() => resolveTimeout(false), timeoutMs).unref();
      })]);
    } finally { clearTimeout(timer); }
  }

  private send(message: unknown): void {
    if (this.closed) throw new Error('Codex app-server is closed');
    const line = JSON.stringify(message) + '\n';
    if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES || this.child.stdin.writableLength + Buffer.byteLength(line) > MAX_MESSAGE_BYTES) throw new Error('Codex message limit exceeded');
    this.child.stdin.write(line);
  }

  private receive(data: Buffer): void {
    this.buffer += this.decoder.write(data);
    while (this.buffer.includes('\n')) {
      const at = this.buffer.indexOf('\n');
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      if (Buffer.byteLength(line) > MAX_MESSAGE_BYTES) return this.fail('Codex message limit exceeded');
      let msg: Record<string, unknown>;
      try { msg = JSON.parse(line); } catch { return this.fail('Invalid Codex message'); }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return this.fail('Invalid Codex message');
      if (typeof msg.method === 'string') {
        if (msg.id !== undefined) {
          if ((typeof msg.id !== 'string' && typeof msg.id !== 'number') || this.incoming.size >= MAX_PENDING) return this.fail('Invalid Codex request');
          const key = JSON.stringify(msg.id);
          if (this.incoming.has(key) || !this.onRequest) return this.fail('Unhandled Codex request');
          this.incoming.add(key);
          try { this.onRequest({ id: msg.id, method: msg.method, params: msg.params }); } catch { return this.fail('Codex request handler failed'); }
        } else {
          if (msg.method === 'serverRequest/resolved' && msg.params && typeof msg.params === 'object') {
            const id = (msg.params as Record<string, unknown>).requestId;
            if (typeof id === 'string' || typeof id === 'number') this.incoming.delete(JSON.stringify(id));
          }
          try { this.onNotification?.(msg.method, msg.params); } catch { return this.fail('Codex notification handler failed'); }
        }
      } else if (typeof msg.id === 'number') {
        const pending = this.pending.get(msg.id);
        if (!pending) continue;
        this.pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.error !== undefined) pending.reject(new Error('Codex app-server rejected request'));
        else if ('result' in msg) pending.resolve(msg.result);
        else { pending.reject(new Error('Invalid Codex response')); return this.fail('Invalid Codex response'); }
      } else return this.fail('Invalid Codex message');
    }
    if (Buffer.byteLength(this.buffer) > MAX_MESSAGE_BYTES) this.fail('Codex message limit exceeded');
  }

  private fail(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(reason)); }
    this.pending.clear();
    this.incoming.clear();
    this.child.stdin.destroy();
    try { this.child.kill(); } catch { /* shutdown will verify exit */ }
  }
}
