import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const DEFAULT_PORT = 7788;
export const stateDir = () => resolve(process.env.AGENTDECK_STATE_DIR || join(homedir(), '.agentdeck'));

export function readToken(): string {
  const token = readFileSync(join(stateDir(), 'token'), 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid AgentMast token');
  return token;
}

function temporaryFile(path: string, contents: string | Buffer, mode: number): string {
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  writeFileSync(temp, contents, { flag: 'wx', mode });
  return temp;
}

export function writeAtomically(path: string, contents: string | Buffer, mode = 0o600): void {
  const temp = temporaryFile(path, contents, mode);
  try {
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

export function loadOrCreateToken(): string {
  try {
    return readToken();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const path = join(stateDir(), 'token');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = temporaryFile(path, `${randomBytes(32).toString('hex')}\n`, 0o600);
  try {
    linkSync(temp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    unlinkSync(temp);
  }
  return readToken();
}

export function readDaemonPort(): number {
  let port: number;
  try {
    port = Number(readFileSync(join(stateDir(), 'port'), 'utf8').trim());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return DEFAULT_PORT;
    throw error;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid AgentMast port');
  return port;
}
