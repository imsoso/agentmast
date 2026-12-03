import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { CodexAppServer } from './app-server.js';

type Thread = { id: string; cwd: string; status: 'open' | 'disconnected' };
type Listener = () => void;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** New threads only. Shared history is never resumed or attached here. */
export class SharedSessions {
  private server?: CodexAppServer;
  private starting?: Promise<CodexAppServer>;
  private readonly threads = new Map<string, Thread>();
  private readonly listeners = new Set<Listener>();
  private closed = false;
  private creating = 0;

  constructor(private readonly executable?: string, private readonly home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'))) {}

  snapshot(): { threads: Thread[]; approvals: never[] } {
    return { threads: [...this.threads.values()].map(thread => ({ ...thread })), approvals: [] };
  }
  subscribe(listener: Listener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private changed(): void { for (const listener of this.listeners) { try { listener(); } catch { /* isolate subscribers */ } } }

  async create(cwd: string): Promise<Thread> {
    if (this.closed) throw new Error('Session manager is closed');
    if (!isAbsolute(cwd) || cwd.length > 4096 || cwd.includes('\0')) throw new Error('Invalid working directory');
    if (this.threads.size + this.creating >= 128) throw new Error('Session limit reached');
    this.creating++;
    try {
      const server = await this.getServer();
      if (this.closed) throw new Error('Session manager is closed');
      const result = await server.request('thread/start', { cwd });
      const thread = result && typeof result === 'object' ? (result as { thread?: { id?: unknown; cwd?: unknown; ephemeral?: unknown } }).thread : undefined;
      if (!thread || typeof thread.id !== 'string' || !uuid.test(thread.id) || typeof thread.cwd !== 'string'
        || !isAbsolute(thread.cwd) || thread.ephemeral !== false || this.threads.has(thread.id)) {
        server.close();
        throw new Error('Invalid thread/start response');
      }
      if (this.closed || this.server !== server) throw new Error('Codex app-server exited');
      const session: Thread = { id: thread.id, cwd: thread.cwd, status: 'open' };
      this.threads.set(thread.id, session);
      this.changed();
      return { ...session };
    } finally { this.creating--; }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const starting = this.starting;
    const server = this.server ?? (starting ? await starting.catch(() => undefined) : undefined);
    if (server) await server.shutdown();
    this.disconnect(server);
  }

  private async getServer(): Promise<CodexAppServer> {
    if (this.server) return this.server;
    if (!this.starting) {
      const starting = CodexAppServer.start({ executable: this.executable, codexHome: this.home }).then(server => {
        this.server = server;
        // Turns and interactive requests are not enabled yet. If one arrives,
        // terminate our own server rather than leave a request unanswered.
        server.setHandlers({ request: () => server.close(), notification: () => {} });
        server.onExit(() => this.disconnect(server));
        return server;
      });
      this.starting = starting;
      void starting.finally(() => { if (this.starting === starting) this.starting = undefined; }).catch(() => {});
    }
    return this.starting;
  }

  private disconnect(server?: CodexAppServer): void {
    if (server && this.server !== server) return;
    this.server = undefined;
    let changed = false;
    for (const thread of this.threads.values()) if (thread.status === 'open') { thread.status = 'disconnected'; changed = true; }
    if (changed) this.changed();
  }
}
