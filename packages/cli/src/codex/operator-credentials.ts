import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, utimesSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeAtomically } from '../local-state.js';

export const OPERATOR_TTL_MS = 24 * 60 * 60_000;

/** Separate from the hook token. Every protected operation must call verify. */
export class OperatorCredentials {
  private readonly directory: string;
  private readonly path: string;

  constructor(stateDirectory: string) {
    this.directory = resolve(stateDirectory, 'codex-managed');
    this.path = join(this.directory, 'operator-token');
  }

  /** Rotate the credential; callers must deliver the result locally, never via an unauthenticated API. */
  issue(): string {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const token = randomBytes(32).toString('hex');
    writeAtomically(this.path, `${token}\n`, 0o600);
    return token;
  }

  revoke(): void {
    try { unlinkSync(this.path); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  /** Reuse an unexpired credential without disconnecting other authorized tabs. */
  loadOrIssue(): string {
    const existing = this.read();
    if (existing) return existing.token;
    try {
      const info = lstatSync(this.path);
      if (info.isFile() && info.mtimeMs <= Date.now() && Date.now() - info.mtimeMs >= OPERATOR_TTL_MS) return this.issue();
      throw new Error('Invalid operator credential file');
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    return this.issue();
  }

  verify(token: unknown): boolean {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
    const stored = this.read();
    if (!stored || !timingSafeEqual(Buffer.from(token, 'ascii'), Buffer.from(stored.token, 'ascii'))) return false;
    if (Date.now() - stored.mtimeMs >= OPERATOR_TTL_MS / 2) {
      const now = new Date();
      try { utimesSync(this.path, now, now); } catch { /* best-effort sliding renewal */ }
    }
    return true;
  }

  private read(): { token: string; mtimeMs: number } | undefined {
    let fd: number | undefined;
    try {
      fd = openSync(this.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const info = fstatSync(fd);
      if (!info.isFile() || info.size !== 65 || info.mtimeMs > Date.now() + 1000 || Date.now() - info.mtimeMs >= OPERATOR_TTL_MS || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0
        || (process.getuid && info.uid !== process.getuid())))) return;
      const stored = readFileSync(fd, 'utf8');
      if (!/^[a-f0-9]{64}\n$/.test(stored)) return;
      return { token: stored.slice(0, 64), mtimeMs: info.mtimeMs };
    } catch {
      return;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}
