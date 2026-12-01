import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bus } from './bus.js';

function createApproval(bus: Bus, id: string, turnId?: string, timeoutSec?: number) {
  return bus.requestApproval({
    id, turnId, sessionId: 'codex-session', origin: 'codex', risk: 'unrated', timeoutSec,
    summary: 'Permission request', detail: { tool: 'Bash', command: 'printf example' },
  });
}

afterEach(() => vi.useRealTimers());

describe('live approval lifecycle', () => {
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
