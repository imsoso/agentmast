import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { writeAtomically } from '../local-state.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REGISTRY_BYTES = 1024 * 1024;
type Registry = { version: 1; threads: Record<string, string> };

/**
 * Exclusive ownership of one AgentMast Codex home. The lock is intentionally
 * not recovered automatically after a crash: another process may still own an
 * app-server. The caller must stop and reap its child before releasing it.
 */
export class OwnedThreads {
  readonly codexHome: string;
  private readonly lockPath: string;
  private readonly registryPath: string;
  private readonly lockFd: number;
  private closed = false;

  constructor(stateDirectory: string) {
    const root = resolve(stateDirectory, 'codex-managed');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const canonicalRoot = realpathSync(root);
    this.lockPath = join(canonicalRoot, 'writer.lock');
    this.registryPath = join(canonicalRoot, 'threads.json');
    this.lockFd = openSync(this.lockPath, 'wx', 0o600);
    try {
      const home = join(canonicalRoot, 'home');
      mkdirSync(home, { mode: 0o700, recursive: true });
      this.codexHome = realpathSync(home);
      if (this.codexHome !== home) throw new Error('Managed Codex home must not be a link');
    } catch (error) {
      closeSync(this.lockFd);
      unlinkSync(this.lockPath);
      throw error;
    }
  }

  /** Register only an ID and rollout path returned by our own thread/start. */
  register(threadId: string, rolloutPath: string): void {
    this.ensureOpen();
    const path = this.relativePath(threadId, rolloutPath);
    const registry = this.read();
    if (Object.hasOwn(registry.threads, threadId)) throw new Error('Thread is already registered');
    registry.threads[threadId] = path;
    const json = JSON.stringify(registry);
    if (Buffer.byteLength(json) > MAX_REGISTRY_BYTES) throw new Error('Thread registry is full');
    writeAtomically(this.registryPath, json + '\n');
  }

  /** Check both the durable registry and a fresh thread/read response. */
  assertOwned(threadId: string, rolloutPath: string): void {
    this.ensureOpen();
    if (!UUID.test(threadId)) throw new Error('Invalid thread ID');
    const registry = this.read();
    const registered = Object.hasOwn(registry.threads, threadId) ? registry.threads[threadId] : undefined;
    if (!registered || registered !== this.validatePath(threadId, rolloutPath)) throw new Error('Thread is not owned by this manager');
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    closeSync(this.lockFd);
    unlinkSync(this.lockPath);
  }

  private ensureOpen(): void { if (this.closed) throw new Error('Thread registry is closed'); }

  private relativePath(threadId: string, rolloutPath: string): string {
    if (!UUID.test(threadId) || typeof rolloutPath !== 'string' || !isAbsolute(rolloutPath)) throw new Error('Invalid thread identity');
    const sessions = join(this.codexHome, 'sessions');
    const path = resolve(rolloutPath);
    const rel = relative(sessions, path);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || !path.endsWith(`${threadId}.jsonl`)) {
      throw new Error('Thread rollout is outside managed storage');
    }
    return rel;
  }

  private validatePath(threadId: string, rolloutPath: string): string {
    const expected = this.relativePath(threadId, rolloutPath);
    let path: string;
    try { path = realpathSync(rolloutPath); } catch { throw new Error('Thread rollout is unavailable'); }
    const actual = this.relativePath(threadId, path);
    if (actual !== expected || !statSync(path).isFile()) throw new Error('Thread rollout is outside managed storage');
    return actual;
  }

  private read(): Registry {
    let raw: string;
    try {
      if (statSync(this.registryPath).size > MAX_REGISTRY_BYTES) throw new Error('Thread registry is too large');
      raw = readFileSync(this.registryPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, threads: {} };
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { throw new Error('Invalid thread registry'); }
    if (!value || typeof value !== 'object' || (value as Registry).version !== 1
      || !(value as Registry).threads || typeof (value as Registry).threads !== 'object'
      || Array.isArray((value as Registry).threads)
      || Object.entries((value as Registry).threads).some(([id, path]) => !UUID.test(id) || typeof path !== 'string')) {
      throw new Error('Invalid thread registry');
    }
    return value as Registry;
  }
}
