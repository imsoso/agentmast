import { afterEach, expect, it, vi } from 'vitest';
import { connectManaged } from './managed-connection';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('clears the old view, reauthenticates on reconnect, and stops retrying after cleanup', () => {
  vi.useFakeTimers();
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    send = vi.fn((_data: string) => {});
    close = vi.fn(() => this.onclose?.());
    constructor(readonly url: string) { sockets.push(this); }
  }
  vi.stubGlobal('location', { protocol: 'http:', host: '127.0.0.1:7788' });
  vi.stubGlobal('WebSocket', FakeSocket);
  const snapshot = vi.fn(), disconnected = vi.fn(), invalid = vi.fn();
  const stop = connectManaged('test-token', { snapshot, disconnected, invalid });
  sockets[0].onopen?.();
  expect(JSON.parse(sockets[0].send.mock.calls[0][0])).toEqual({ type: 'authenticate', token: 'test-token', supportsApprovals: true, supportsInput: true });
  sockets[0].onmessage?.({ data: JSON.stringify({ type: 'snapshot', threads: [{ id: 'old' }], approvals: [], inputs: [] }) });
  expect(snapshot).toHaveBeenCalledOnce();
  sockets[0].onclose?.();
  expect(disconnected).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1000);
  expect(sockets).toHaveLength(2);
  sockets[1].onopen?.();
  expect(sockets[1].send).toHaveBeenCalledOnce();
  sockets[1].onmessage?.({ data: JSON.stringify({ type: 'snapshot', threads: [{ id: 'old' }], approvals: [{ id: 'pending' }] }) });
  expect(snapshot).toHaveBeenLastCalledWith({ threads: [{ id: 'old' }], approvals: [{ id: 'pending' }], inputs: [] });
  stop();
  sockets[1].onopen?.();
  expect(sockets[1].send).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(20_000);
  expect(sockets).toHaveLength(2);
  expect(disconnected).toHaveBeenCalledOnce();
  expect(invalid).not.toHaveBeenCalled();
});
