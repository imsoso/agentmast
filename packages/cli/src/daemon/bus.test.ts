import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bus } from './bus.js';

function createApproval(bus: Bus, id: string, turnId?: string, timeoutSec?: number) {
  return bus.requestApproval({
    id, turnId, sessionId: 'codex-session', origin: 'codex', risk: 'unrated', timeoutSec,
    summary: 'Permission request', detail: { tool: 'Bash', command: 'printf example' },
  });
}

afterEach(() => vi.useRealTimers());

it('publishes bridge session updates and removals through the bus without touching native observations', () => {
  const bus = new Bus({ mode: 'live' });
  const events: unknown[] = [];
  bus.subscribe(event => events.push(event));
  bus.ingest({ sessionId: 'desktop', kind: 'codex', ts: 1, type: 'session_start' });
  const managed = { id: 'card', managed: true, managedThreadId: 'thread', kind: 'codex' as const, title: 'project', cwd: '/tmp/project', status: 'running' as const, startedAt: 1, lastEventAt: 2, pendingApprovalIds: [], tokens: {} };
  bus.setManagedSessions([managed]);
  expect(bus.snapshot().sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'desktop' }), managed]));
  expect(events).toContainEqual({ type: 'session_update', session: managed });
  bus.setManagedSessions([]);
  expect(bus.snapshot().sessions.map(session => session.id)).toEqual(['desktop']);
  expect(events).toContainEqual({ type: 'session_removed', sessionId: 'card' });
});

it('publishes a bounded reply preview without logging it or changing session activity', () => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-reply-'));
  vi.stubEnv('AGENTDECK_STATE_DIR', directory);
  try {
    const bus = new Bus({ mode: 'live', persist: true });
    const trace = { sessionId: 'preview-test', kind: 'codex' } as const;
    bus.ingest({ ...trace, type: 'prompt', ts: 1, text: 'secret prompt text' });
    bus.ingest({ ...trace, type: 'tool_pre', ts: 2, tool: { name: 'Bash', input: { command: 'echo secret_token' } } });
    bus.ingest({ ...trace, type: 'stop', ts: 3, replyPreview: 'First private reply' });
    bus.ingest({ ...trace, type: 'reply_preview', ts: 4, replyPreview: 'Second private reply '.repeat(100) });
    const [session] = bus.snapshot().sessions;
    expect(session).toMatchObject({ lastEventAt: 3, status: 'turn_done' });
    expect(session.lastReply).toHaveLength(360);
    expect(session.lastReply).toMatch(/^Second private reply.+…$/);
    const log = readFileSync(join(directory, 'events.jsonl'), 'utf8');
    expect(log).not.toMatch(/private reply|replyPreview|reply_preview|secret prompt text|secret_token/);
    expect(log).toContain('"name":"Bash"');
  } finally {
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('live approval lifecycle', () => {
  it('rejects invented permission update identifiers without resolving the request', async () => {
    const bus = new Bus({mode:'live'});
    const pending = bus.requestApproval({id:'a',sessionId:'s',origin:'claude-code',risk:'unrated',summary:'Permission',detail:{tool:'Bash',command:'pwd'},permissionSuggestions:[{id:'allowed',display:'{}'}]});
    expect(bus.decide({approvalId:'a',action:'approve',by:'web',suggestionId:'forged'})).toBe(false);
    expect(bus.decide({approvalId:'a',action:'reject',by:'web',suggestionId:'allowed'})).toBe(false);
    expect(bus.decide({approvalId:'a',action:'approve',by:'web',suggestionId:'allowed'})).toBe(true);
    await expect(pending).resolves.toMatchObject({suggestionId:'allowed'});
  });
  it('uses the first response for each independent approval', async () => {
    const bus = new Bus({ mode: 'live' });
    const first = createApproval(bus, 'first');
    const second = createApproval(bus, 'second');
    expect(bus.snapshot().sessions[0]).toMatchObject({ kind: 'codex', status: 'waiting_approval' });
    expect(bus.decide({ approvalId: 'first', action: 'approve', by: 'web' })).toBe(true);
    expect(bus.decide({ approvalId: 'first', action: 'reject', by: 'web' })).toBe(false);
    expect(bus.snapshot().sessions[0]).toMatchObject({ status: 'waiting_approval', pendingApprovalIds: ['second'] });
    bus.decide({ approvalId: 'second', action: 'reply', text: 'Please adjust it.', by: 'web' });
    await expect(first).resolves.toMatchObject({ action: 'approve' });
    await expect(second).resolves.toMatchObject({ action: 'reply', text: 'Please adjust it.' });
    expect(bus.snapshot().sessions[0].status).toBe('running');
  });

  it('returns to the native prompt after a timeout or a web deferral', async () => {
    vi.useFakeTimers();
    const bus = new Bus({ mode: 'live' });
    const timed = createApproval(bus, 'timed', undefined, 1);
    const deferred = createApproval(bus, 'deferred');
    await vi.advanceTimersByTimeAsync(1000);
    await expect(timed).resolves.toMatchObject({ by: 'timeout' });
    expect(bus.snapshot().sessions[0].status).toBe('waiting_approval');
    bus.decide({ approvalId: 'deferred', action: 'defer', by: 'web' });
    await expect(deferred).resolves.toMatchObject({ action: 'defer' });
    expect(bus.snapshot()).toMatchObject({ approvals: [], sessions: [{ status: 'waiting_terminal' }] });
  });

  it('cleans up only the interrupted turn and ignores its late permission requests', async () => {
    const bus = new Bus({ mode: 'live' });
    const older = createApproval(bus, 'older', 'old-turn');
    const newer = createApproval(bus, 'newer', 'new-turn');
    bus.ingest({ sessionId: 'codex-session', turnId: 'old-turn', kind: 'codex', type: 'interrupt', ts: Date.now() });
    await expect(older).resolves.toMatchObject({ by: 'cancelled' });
    await expect(createApproval(bus, 'late', 'old-turn')).resolves.toMatchObject({ by: 'cancelled' });
    expect(bus.snapshot().approvals.map(approval => approval.id)).toEqual(['newer']);
    bus.ingest({ sessionId: 'codex-session', kind: 'codex', type: 'session_end', ts: Date.now() });
    await expect(newer).resolves.toMatchObject({ by: 'session_end' });
    expect(bus.snapshot()).toMatchObject({ approvals: [], sessions: [{ status: 'done' }] });
  });

  it('rejects a web decision after the deadline even if the timer callback has not run', async () => {
    vi.useFakeTimers();
    const bus = new Bus({ mode: 'live' });
    const approval = createApproval(bus, 'expired', undefined, 1);
    vi.setSystemTime(Date.now() + 1000);

    expect(bus.decide({ approvalId: 'expired', action: 'approve', by: 'web' })).toBe(false);
    await expect(approval).resolves.toMatchObject({ by: 'timeout' });
  });
});
