import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { OperatorCredentials } from './operator-credentials.js';
import { OperatorPairing } from './operator-pairing.js';

const dirs: string[] = [];
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-pairing-'));
  dirs.push(dir);
  const credentials = new OperatorCredentials(dir);
  return { credentials, pairing: new OperatorPairing(credentials) };
}
afterEach(() => { vi.useRealTimers(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('requires local confirmation and grants the credential only once', () => {
  const { credentials, pairing } = setup();
  const request = pairing.begin();
  expect(pairing.claim(request.id)).toEqual({ status: 'waiting' });
  expect(pairing.confirm('wrong')).toBe(false);
  expect(pairing.confirm(request.code)).toBe(true);
  expect(pairing.confirm(request.code)).toBe(false);
  const result = pairing.claim(request.id);
  expect(result.status).toBe('approved');
  if (result.status === 'approved') expect(credentials.verify(result.token)).toBe(true);
  expect(pairing.claim(request.id)).toEqual({ status: 'expired' });
});

it('expires challenges and does not restore a revoked credential', () => {
  vi.useFakeTimers();
  const { credentials, pairing } = setup();
  const first = pairing.begin();
  vi.advanceTimersByTime(120_000);
  expect(pairing.confirm(first.code)).toBe(false);
  expect(pairing.claim(first.id)).toEqual({ status: 'expired' });
  const second = pairing.begin();
  expect(pairing.confirm(second.code)).toBe(true);
  credentials.revoke();
  expect(pairing.claim(second.id)).toEqual({ status: 'expired' });
});

it('uses an existing credential without disconnecting previously paired browsers', () => {
  const { credentials, pairing } = setup();
  const existing = credentials.issue();
  const request = pairing.begin();
  expect(pairing.confirm(request.code)).toBe(true);
  expect(pairing.claim(request.id)).toEqual({ status: 'approved', token: existing });
  expect(credentials.verify(existing)).toBe(true);
});

it('cancels a dismissed pairing without granting a credential', () => {
  const { pairing } = setup();
  const request = pairing.begin();
  pairing.cancel(request.id);
  expect(pairing.confirm(request.code)).toBe(false);
  expect(pairing.claim(request.id)).toEqual({ status: 'expired' });
});
