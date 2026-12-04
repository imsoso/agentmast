import { afterEach, expect, it, vi } from 'vitest';
import { attachCommandArbitration } from './proxy-command-arbitration.js';
import type { ProxyConnection } from './proxy-transport.js';

const request = { id: 42, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread', turnId: 'turn', itemId: 'item', kind: 'command', command: 'pwd', cwd: '/workspace', availableDecisions: ['accept', 'decline'] } };
function setup(timeoutMs = 120_000, upstreamRequest: unknown = request) {
  const upstream = vi.fn((_data: string) => true);
  const client = vi.fn((_data: string) => true);
  const close = vi.fn();
  const publish = vi.fn();
  const changed = vi.fn();
  const connection: ProxyConnection = { sendUpstream: upstream, sendClient: client, close };
  const arbitration = attachCommandArbitration(connection, { publish, changed, timeoutMs });
  const receive = (direction: 'client' | 'upstream', msg: unknown) => connection.onMessage?.(direction, Buffer.from(JSON.stringify(msg)), false);
  receive('upstream', upstreamRequest);
  const approval = publish.mock.calls[0][0] as { id: string; contextHash: string };
  return { receive, approval, arbitration, connection, upstream, client, close, changed };
}
afterEach(() => vi.useRealTimers());

it.each(['terminal', 'remote'] as const)('dispatches one upstream answer when %s wins', winner => {
  const { receive, approval, arbitration, connection, upstream, client, changed } = setup();
  expect(JSON.parse(client.mock.calls[0][0])).toEqual(request);
  const native = () => receive('client', { id: 42, result: { decision: 'decline' } });
  const remote = () => arbitration.decide(approval.id, 'accept', approval.contextHash);
  if (winner === 'remote') { expect(remote()).toBe('submitted'); expect(native()).toBe(false); }
  else { expect(native()).toBe(false); expect(remote()).toBe('submitting'); }
  expect(upstream).toHaveBeenCalledOnce();
  expect(JSON.parse(upstream.mock.calls[0][0]).result.decision).toBe(winner === 'remote' ? 'accept' : 'decline');
  expect(changed).toHaveBeenCalledWith(approval.id, 'submitting');
  receive('upstream', { method: 'serverRequest/resolved', params: { threadId: 'thread', requestId: 42 } });
  expect(changed).toHaveBeenCalledWith(approval.id, 'resolved');
  expect(native()).toBe(false);
  expect(remote()).toBe('resolved');
  expect(upstream).toHaveBeenCalledOnce();
  connection.onClose?.();
});

it('submits only the upstream persistent prefix once after a matching review', () => {
  const prefix = ['git', 'status'];
  const offered = { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } };
  const { receive, approval, arbitration, connection, upstream } = setup(120_000, {
    ...request, params: { ...request.params, command:'git status', proposedExecpolicyAmendment:prefix, availableDecisions:['accept', offered, 'decline'] },
  });
  expect(arbitration.decide(approval.id, 'acceptPrefix', 'wrong')).toBe('not_found');
  expect(arbitration.decide(approval.id, 'acceptPrefix', approval.contextHash)).toBe('submitted');
  expect(JSON.parse(upstream.mock.calls[0][0]).result).toEqual({ decision: offered });
  expect(receive('client', { id:42, result:{ decision:'decline' } })).toBe(false);
  expect(arbitration.decide(approval.id, 'acceptPrefix', approval.contextHash)).toBe('submitting');
  expect(upstream).toHaveBeenCalledOnce();
  connection.onClose?.();
});

it('falls back to the native prompt after the remote offer expires', () => {
  vi.useFakeTimers();
  const { receive, approval, arbitration, connection, upstream, changed } = setup(100);
  vi.advanceTimersByTime(100);
  expect(changed).toHaveBeenCalledWith(approval.id, 'expired');
  expect(arbitration.decide(approval.id, 'accept', approval.contextHash)).toBe('not_found');
  expect(receive('client', { id: 42, result: { decision: 'accept' } })).toBe(false);
  expect(receive('client', { id: 42, result: { decision: 'decline' } })).toBe(false);
  expect(upstream).toHaveBeenCalledOnce();
  connection.onClose?.();
});

it('does not forward a late native answer after an expired turn completes', () => {
  vi.useFakeTimers();
  const { receive, connection, upstream } = setup(100);
  vi.advanceTimersByTime(100);
  receive('upstream', { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn' } } });
  expect(receive('client', { id: 42, result: { decision: 'accept' } })).toBe(false);
  expect(upstream).not.toHaveBeenCalled();
  connection.onClose?.();
});

it('leaves unrelated messages alone and rejects stale or unsupported remote decisions', () => {
  const { receive, approval, arbitration, connection, upstream } = setup();
  expect(receive('upstream', { id: 2, method: 'other/request', params: {} })).toBeUndefined();
  expect(receive('client', { id: 2, result: {} })).toBeUndefined();
  expect(arbitration.decide(approval.id, 'accept', 'wrong')).toBe('not_found');
  expect(arbitration.decide(approval.id, 'acceptForSession', approval.contextHash)).toBe('invalid'); // upstream did not offer it
  expect(upstream).not.toHaveBeenCalled();
  connection.onClose?.();
});
