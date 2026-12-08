import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OPERATOR_TTL_MS, OperatorCredentials } from './operator-credentials.js';

const dirs: string[] = [];
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-operator-'));
  dirs.push(dir);
  return { dir, credentials: new OperatorCredentials(dir), path: join(dir, 'codex-managed', 'operator-token') };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('operator credentials', () => {
  it('issues a separate random credential and makes rotation and revocation effective on each check', () => {
    const { credentials } = setup();
    expect(credentials.verify('a'.repeat(64))).toBe(false);
    const first = credentials.issue();
    expect(credentials.verify(first)).toBe(true);
    expect(credentials.verify('a'.repeat(64))).toBe(false);
    const second = credentials.issue();
    expect(second).not.toBe(first);
    expect(credentials.verify(first)).toBe(false);
    expect(credentials.verify(second)).toBe(true);
    credentials.revoke();
    expect(credentials.verify(second)).toBe(false);
    credentials.revoke();
  });

  it('rejects malformed, exposed, or linked credential files', () => {
    const { dir, credentials, path } = setup();
    const token = credentials.issue();
    writeFileSync(path, `${token}x`);
    expect(credentials.verify(token)).toBe(false);
    writeFileSync(path, `${token}\n`);
    if (process.platform !== 'win32') {
      chmodSync(path, 0o644);
      expect(credentials.verify(token)).toBe(false);
      rmSync(path);
      const target = join(dir, 'target');
      writeFileSync(target, `${token}\n`, { mode: 0o600 });
      symlinkSync(target, path);
      expect(credentials.verify(token)).toBe(false);
    }
    expect(credentials.verify(null)).toBe(false);
    expect(credentials.verify('not-a-token')).toBe(false);
  });

  it('renews an active credential after half its TTL while expiring inactive ones', () => {
    const { credentials, path } = setup();
    const token = credentials.issue();
    const halfAged = new Date(Date.now() - OPERATOR_TTL_MS / 2 - 1000);
    utimesSync(path, halfAged, halfAged);
    expect(credentials.verify(token)).toBe(true);
    expect(statSync(path).mtimeMs).toBeGreaterThan(halfAged.getTime());
    const expired = new Date(Date.now() - OPERATOR_TTL_MS - 1000);
    utimesSync(path, expired, expired);
    expect(credentials.verify(token)).toBe(false);
  });
});
