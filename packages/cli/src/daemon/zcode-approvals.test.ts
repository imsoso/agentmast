import { describe, expect, it } from 'vitest';
import { Bus } from './bus.js';
import { ZCodeApprovals } from './zcode-approvals.js';

describe('ZCode permission requests', () => {
  const sessionId = 'zcode-session';
  const fingerprint = 'a'.repeat(64);
  const identity = { id: 'native-call', fingerprint };

  it('shares a pending approval and replays deferral for sequential hooks', async () => {
    const requests = new ZCodeApprovals();
    const bus = new Bus({ mode: 'live' });
    let count = 0;
    const create = () => {
      const id = `approval-${++count}`;
      const decision = bus.requestApproval({ id, sessionId, origin: 'zcode', risk: 'unrated', summary: 'Permission request', detail: { tool: 'Bash' } });
      return { id, decision, waiters: 0 };
    };
    try {
      const key = requests.key(sessionId, identity)!;
      const first = requests.getOrCreate(key, create);
      expect(requests.getOrCreate(key, create)).toBe(first);
      expect(bus.snapshot().approvals).toHaveLength(1);
      bus.decide({ approvalId: first.id, action: 'defer', by: 'web' });
      await expect(first.decision).resolves.toMatchObject({ action: 'defer' });
      const next = requests.getOrCreate(key, create);
      await expect(next.decision).resolves.toMatchObject({ approvalId: first.id, action: 'defer' });
      expect(bus.snapshot().approvals).toEqual([]);
      expect(count).toBe(1);
    } finally {
      requests.close();
      bus.reset();
    }
  });

  it('does not reuse an approved call when the next request has matching arguments but no ID', async () => {
    const requests = new ZCodeApprovals();
    const bus = new Bus({ mode: 'live' });
    const second = { id: 'second-call', fingerprint };
    const create = (id: string) => ({
      id, waiters: 0, decision: bus.requestApproval({ id, sessionId, origin: 'zcode', risk: 'unrated',
        summary: 'Permission request', detail: { tool: 'Bash' } }),
    });
    try {
      const firstKey = requests.key(sessionId, identity)!;
      const first = requests.getOrCreate(firstKey, () => create('first'));
      bus.decide({ approvalId: first.id, action: 'approve', by: 'web' });
      await expect(first.decision).resolves.toMatchObject({ action: 'approve' });

      // A's PostToolUse and B's PreToolUse can both be lost. B must stay native.
      expect(requests.key(sessionId, { fingerprint })).toBeUndefined();
      expect(requests.key(sessionId, { id: ' ', fingerprint })).toBeUndefined();
      expect(requests.key(sessionId, { ...identity, fingerprint: 'b'.repeat(64) })).not.toBe(firstKey);
      expect(requests.key('another-session', identity)).not.toBe(firstKey);
      const next = requests.getOrCreate(requests.key(sessionId, second)!, () => create('second'));
      expect(next).not.toBe(first);
      expect(bus.snapshot().approvals.map(approval => approval.id)).toEqual(['second']);
      bus.decide({ approvalId: next.id, action: 'reject', by: 'web' });
      await expect(next.decision).resolves.toMatchObject({ approvalId: 'second', action: 'reject' });
    } finally {
      requests.close();
      bus.reset();
    }
  });
});
