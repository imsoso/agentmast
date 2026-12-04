import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestLifecycle, type UpstreamRequest } from './request-lifecycle.js';

const request: UpstreamRequest = { generation: 'g1', requestId: 12, threadId: 't1', turnId: 'turn1' };
let expire: ReturnType<typeof vi.fn>;
let recycle: ReturnType<typeof vi.fn>;
let lifecycle: RequestLifecycle;
beforeEach(() => {
  vi.useFakeTimers();
  expire = vi.fn(); recycle = vi.fn();
  lifecycle = new RequestLifecycle({ reconnectMs: 100, settleMs: 200, expire, recycle });
});
afterEach(() => { lifecycle.close(); vi.useRealTimers(); });

describe('Codex server request lifecycle', () => {
  it.each(['native', 'remote'] as const)('reserves only the first response when %s wins', winner => {
    const id = lifecycle.create(request, 1000, ['terminal', 'telegram']);
    const native = vi.fn();
    const remote = vi.fn();
    const submitNative = () => lifecycle.submitUpstream('g1', 12, 't1', native);
    const submitRemote = () => lifecycle.submit(id, remote);
    const first = winner === 'native' ? submitNative : submitRemote;
    const second = winner === 'native' ? submitRemote : submitNative;
    expect(first()).toBe('submitted');
    expect(second()).toBe('submitting');
    expect(native.mock.calls.length + remote.mock.calls.length).toBe(1);
    lifecycle.resolved('g1', 12, 't1');
    expect(submitRemote()).toBe('resolved');
    expect(submitNative()).toBe('resolved');
    expect(native.mock.calls.length + remote.mock.calls.length).toBe(1);
  });

  it('does not match native responses from another generation, thread, or typed request id', () => {
    const id = lifecycle.create(request, 1000, ['terminal']);
    const send = vi.fn();
    expect(lifecycle.submitUpstream('g2', 12, 't1', send)).toBe('not_found');
    expect(lifecycle.submitUpstream('g1', 12, 'other', send)).toBe('not_found');
    expect(lifecycle.submitUpstream('g1', '12', 't1', send)).toBe('not_found');
    expect(lifecycle.submit(id, send)).toBe('submitted');
    expect(send).toHaveBeenCalledOnce();
  });

  it('reserves once and waits for a matching upstream resolution', () => {
    const id = lifecycle.create(request, 1000, ['web', 'telegram']);
    const send = vi.fn();
    expect(lifecycle.submit(id, send)).toBe('submitted');
    expect(lifecycle.submit(id, send)).toBe('submitting');
    lifecycle.resolved('old-generation', 12, 't1');
    lifecycle.resolved('g1', 12, 'other-thread');
    expect(lifecycle.submit(id, send)).toBe('submitting');
    lifecycle.resolved('g1', 12, 't1');
    expect(lifecycle.submit(id, send)).toBe('resolved');
    expect(send).toHaveBeenCalledOnce();
    expect(() => lifecycle.create(request, 1000, ['web'])).toThrow('Duplicate');
    vi.advanceTimersByTime(500);
    expect(recycle).not.toHaveBeenCalled();
  });

  it('expires after the last channel disconnects, unless it reconnects', () => {
    const id = lifecycle.create(request, 1000, ['web', 'telegram']);
    lifecycle.setChannel(id, 'web', false);
    vi.advanceTimersByTime(200);
    expect(expire).not.toHaveBeenCalled();
    lifecycle.setChannel(id, 'telegram', false);
    vi.advanceTimersByTime(80);
    lifecycle.setChannel(id, 'web', true);
    vi.advanceTimersByTime(200);
    expect(expire).not.toHaveBeenCalled();
    lifecycle.setChannel(id, 'web', false);
    vi.advanceTimersByTime(80);
    lifecycle.setChannel(id, 'web', false);
    vi.advanceTimersByTime(20);
    expect(expire).toHaveBeenCalledOnce();
    expect(lifecycle.submit(id, vi.fn())).toBe('submitting');
    lifecycle.turnCompleted('g1', 't1', 'turn1');
    expect(lifecycle.submit(id, vi.fn())).toBe('expired');
  });

  it('expires on creation with no capable channel, bounded by the original deadline', () => {
    lifecycle.create(request, 50, []);
    vi.advanceTimersByTime(50);
    expect(expire).toHaveBeenCalledWith(request);
  });

  it('does not dispatch if an observer closes the request during reservation', () => {
    lifecycle.close();
    lifecycle = new RequestLifecycle({
      reconnectMs: 100, settleMs: 200, expire, recycle,
      changed: (_id, phase) => { if (phase === 'submitting') lifecycle.resolved('g1', 12, 't1'); },
    });
    const id = lifecycle.create(request, 1000, ['web']);
    const send = vi.fn();
    expect(lifecycle.submit(id, send)).toBe('resolved');
    expect(send).not.toHaveBeenCalled();
  });

  it('never replays an ambiguous submission and recycles an unresponsive generation', () => {
    const id = lifecycle.create(request, 1000, ['web']);
    const second = lifecycle.create({ ...request, requestId: '2' }, 1000, ['web']);
    const dispatch = vi.fn(() => { throw new Error('write failed'); });
    expect(lifecycle.submit(id, dispatch)).toBe('submitted');
    vi.advanceTimersByTime(200);
    expect(lifecycle.submit(id, dispatch)).toBe('unknown');
    expect(lifecycle.submit(second, dispatch)).toBe('invalidated');
    expect(dispatch).toHaveBeenCalledOnce();
    expect(recycle).toHaveBeenCalledOnce();
    expect(recycle).toHaveBeenCalledWith('g1');
  });

  it('ignores stale events and invalidates only the requested process generation', () => {
    const id = lifecycle.create(request, 1000, ['web']);
    const second = lifecycle.create({ ...request, generation: 'g2' }, 1000, ['web']);
    lifecycle.turnCompleted('g1', 't1', 'other-turn');
    lifecycle.invalidate('g1');
    expect(() => lifecycle.create(request, 1000, ['web'])).toThrow('invalidated');
    expect(lifecycle.submit(id, vi.fn())).toBe('invalidated');
    const send = vi.fn();
    expect(lifecycle.submit(second, send)).toBe('submitted');
    lifecycle.resolved('g1', 12, 't1');
    expect(lifecycle.submit(second, send)).toBe('submitting');
  });
});
