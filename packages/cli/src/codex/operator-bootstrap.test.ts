import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { OperatorBootstrap } from './operator-bootstrap.js';
import { OPERATOR_TTL_MS, OperatorCredentials } from './operator-credentials.js';

it('exchanges a single-use short-lived ticket for a short-lived operator credential', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-bootstrap-'));
  try {
    const credentials = new OperatorCredentials(dir);
    const bootstrap = new OperatorBootstrap(credentials);
    const ticket = bootstrap.issue();
    expect(bootstrap.claim('a'.repeat(64))).toBeUndefined();
    const token = bootstrap.claim(ticket);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect(credentials.verify(token)).toBe(true);
    expect(bootstrap.claim(ticket)).toBeUndefined();
    const next = bootstrap.issue();
    expect(bootstrap.claim(next)).toBe(token);
    const old = new Date(Date.now() - OPERATOR_TTL_MS - 5000);
    utimesSync(join(dir, 'codex-managed', 'operator-token'), old, old);
    expect(credentials.verify(token)).toBe(false);
    const replacement = bootstrap.claim(bootstrap.issue());
    expect(replacement).not.toBe(token);
    expect(credentials.verify(replacement)).toBe(true);
    bootstrap.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it('expires unclaimed tickets and bounds pending launches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-bootstrap-'));
  try {
    vi.useFakeTimers();
    const bootstrap = new OperatorBootstrap(new OperatorCredentials(dir));
    const tickets = Array.from({ length: 8 }, () => bootstrap.issue());
    expect(() => bootstrap.issue()).toThrow('Too many');
    vi.advanceTimersByTime(120_000);
    expect(bootstrap.claim(tickets[0])).toBeUndefined();
    expect(bootstrap.issue()).toMatch(/^[a-f0-9]{64}$/);
  } finally { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); }
});
