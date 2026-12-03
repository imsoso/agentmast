import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OwnedThreads } from './owned-threads.js';

const dirs: string[] = [];
const id = '018fedcb-1234-7890-abcd-0123456789ab';
const other = '018fedcb-1234-7890-abcd-0123456789ac';
function setup() {
  const state = mkdtempSync(join(tmpdir(), 'agentmast-ownership-'));
  dirs.push(state);
  const registry = new OwnedThreads(state);
  const sessions = join(registry.codexHome, 'sessions', '2026', '12', '03');
  mkdirSync(sessions, { recursive: true });
  const rollout = join(sessions, `rollout-${id}.jsonl`);
  writeFileSync(rollout, '{}');
  return { state, registry, sessions, rollout };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('managed Codex thread ownership', () => {
  it('requires registration and a matching managed rollout across restarts', () => {
    const { state, registry, rollout } = setup();
    expect(() => registry.assertOwned(id, rollout)).toThrow();
    registry.register(id, rollout);
    expect(() => registry.assertOwned(id, rollout)).not.toThrow();
    const another = join(registry.codexHome, 'sessions', `other-${id}.jsonl`);
    writeFileSync(another, '{}');
    expect(() => registry.assertOwned(id, another)).toThrow('not owned');
    registry.close();
    const resumed = new OwnedThreads(state);
    expect(() => resumed.assertOwned(id, rollout)).not.toThrow();
    expect(() => resumed.assertOwned(other, rollout)).toThrow();
    resumed.close();
  });

  it('registers a path before Codex creates the rollout, but refuses to resume it', () => {
    const { registry, rollout } = setup();
    rmSync(rollout);
    registry.register(id, rollout);
    expect(() => registry.assertOwned(id, rollout)).toThrow('unavailable');
    writeFileSync(rollout, '{}');
    expect(() => registry.assertOwned(id, rollout)).not.toThrow();
    registry.close();
  });

  it('excludes a second writer and rejects use after release', () => {
    const { state, registry, rollout } = setup();
    expect(() => new OwnedThreads(state)).toThrow();
    registry.close();
    expect(() => registry.register(id, rollout)).toThrow('closed');
    const next = new OwnedThreads(state);
    next.close();
  });

  it('rejects external paths and links to them', () => {
    const { state, registry, sessions } = setup();
    const outside = join(state, `rollout-${id}.jsonl`);
    writeFileSync(outside, '{}');
    const link = join(sessions, `rollout-${id}.jsonl`);
    rmSync(link);
    symlinkSync(outside, link);
    expect(() => registry.register(id, outside)).toThrow();
    registry.register(id, link);
    expect(() => registry.assertOwned(id, link)).toThrow();
    registry.close();
  });

  it('fails closed for a corrupt registry or a missing rollout', () => {
    const { state, registry, rollout } = setup();
    writeFileSync(join(state, 'codex-managed', 'threads.json'), '{');
    expect(() => registry.register(id, rollout)).toThrow('Invalid thread registry');
    rmSync(rollout);
    expect(() => registry.assertOwned(id, rollout)).toThrow();
    registry.close();
  });
});
