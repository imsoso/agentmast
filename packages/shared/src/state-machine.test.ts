import { describe, expect, it } from 'vitest';
import { reduceSession } from './state-machine.js';
import type { AgentEvent, Session } from './types.js';

let ts = 0;
const ev = (type: AgentEvent['type'], extra: Partial<AgentEvent> = {}): AgentEvent => ({
  sessionId: 's1',
  kind: 'claude-code',
  ts: ++ts,
  type,
  ...extra,
});

const run = (...events: AgentEvent[]) =>
  events.reduce<Session | undefined>((s, e) => reduceSession(s, e), undefined)!;

describe('session state machine', () => {
  it('starts idle and goes running on prompt', () => {
    expect(run(ev('session_start')).status).toBe('idle');
    expect(run(ev('session_start'), ev('prompt', { text: 'fix bug' })).status).toBe('running');
  });

  it('leaves waiting_approval after the last pending approval is resolved', () => {
    const s = run(
      ev('session_start'),
      ev('prompt'),
      ev('approval_request', { approvalId: 'a1', tool: { name: 'Bash', input: { command: 'rm -rf dist' } } }),
    );
    expect(s.status).toBe('waiting_approval');
    expect(s.pendingApprovalIds).toEqual(['a1']);
    expect(s.lastAction).toBe('Bash: rm -rf dist');
    const both = reduceSession(s, ev('approval_request', { approvalId: 'a2' }));
    expect(both.pendingApprovalIds).toEqual(['a1', 'a2']);
    const remaining = reduceSession(both, ev('approval_resolved', { approvalId: 'a1' }));
    expect(remaining.status).toBe('waiting_approval');
    expect(remaining.pendingApprovalIds).toEqual(['a2']);
    const resolved = reduceSession(remaining, ev('approval_resolved', { approvalId: 'a2' }));
    expect(resolved.status).toBe('running');
    expect(resolved.pendingApprovalIds).toEqual([]);
  });

  it('ignores resolution of a stale approval id', () => {
    const s = run(ev('session_start'), ev('approval_request', { approvalId: 'a2' }));
    expect(reduceSession(s, ev('approval_resolved', { approvalId: 'old' })).status).toBe('waiting_approval');
  });

  it('tool events do not clear waiting_approval', () => {
    const s = run(ev('session_start'), ev('approval_request', { approvalId: 'a3' }), ev('tool_pre', { tool: { name: 'Read', input: {} } }));
    expect(s.status).toBe('waiting_approval');
  });

  it('waits for input on stop or an idle prompt', () => {
    expect(run(ev('session_start'), ev('prompt'), ev('stop')).status).toBe('turn_done');
    expect(run(ev('session_start'), ev('prompt'), ev('stop'), ev('prompt')).status).toBe('running');
    expect(run(ev('session_start'), ev('notify', { notifyKind: 'idle_prompt' })).status).toBe('waiting_input');
  });

  it('waits for a native permission prompt in the terminal', () => {
    const s = run(ev('session_start'), ev('prompt'), ev('notify', { notifyKind: 'permission_prompt' }));
    expect(s.status).toBe('waiting_terminal');
    expect(reduceSession(s, ev('tool_post')).status).toBe('running');
  });

  it('ends an interrupted turn while preserving any separately tracked question and usage', () => {
    for (const waiting of [false, true]) {
      const events = [ev('session_start'), ev('prompt'), ev('usage', { usage: { input: 10, output: 2 } }),
        ev('input_status', { pendingInputCount: 1 })];
      if (waiting) events.push(ev('notify', { notifyKind: 'permission_prompt' }));
      const interrupted = run(...events, ev('interrupt', { text: 'Turn interrupted' }));
      expect(interrupted).toMatchObject({ status: 'turn_done', lastAction: 'Turn interrupted', pendingInputCount: 1, tokens: { input: 10, output: 2 } });
      expect(interrupted.nativeApprovalPending).toBeUndefined();
      expect(reduceSession(interrupted, ev('prompt')).status).toBe('running');
    }
  });

  it('done is terminal until a new session_start', () => {
    const s = run(ev('session_start'), ev('session_end'), ev('prompt'));
    expect(s.status).toBe('done');
    expect(reduceSession(s, ev('session_start')).status).toBe('idle');
  });

  it('accumulates usage', () => {
    const s = run(ev('session_start'), ev('usage', { usage: { input: 100, output: 20 } }), ev('usage', { usage: { input: 50, cacheRead: 7, cacheCreation: 3 } }));
    expect(s.tokens).toEqual({ input: 150, output: 20, cacheRead: 7, cacheCreation: 3 });
  });

  it('replaces live totals without reviving the session or refreshing its activity timestamp', () => {
    const done = run(ev('session_start'), ev('session_end'));
    expect(done.tokens).toEqual({});
    const update = ev('usage', { usageMode: 'total', usage: { input: 2, cacheRead: 0 } });
    const updated = reduceSession(reduceSession(done, update), update);
    expect(updated).toMatchObject({ status: 'done', lastEventAt: done.lastEventAt, tokens: { input: 2, cacheRead: 0 } });
    expect(updated.tokens).toEqual({ input: 2, cacheRead: 0 });
    expect(reduceSession(updated, ev('usage', { usageMode: 'total', usage: {} })).tokens).toEqual({});
  });
});
