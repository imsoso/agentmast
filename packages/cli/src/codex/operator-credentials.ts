import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeAtomically } from '../local-state.js';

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

  verify(token: unknown): boolean {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
    let fd: number | undefined;
    try {
      fd = openSync(this.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const info = fstatSync(fd);
      if (!info.isFile() || info.size !== 65 || (process.platform !== 'win32' && ((info.mode & 0o077) !== 0
        || (process.getuid && info.uid !== process.getuid())))) return false;
      const stored = readFileSync(fd, 'utf8');
      if (!/^[a-f0-9]{64}\n$/.test(stored)) return false;
      return timingSafeEqual(Buffer.from(token, 'ascii'), Buffer.from(stored.slice(0, 64), 'ascii'));
    } catch {
      return false;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
}
