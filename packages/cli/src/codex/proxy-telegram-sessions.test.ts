import { expect, it, vi } from 'vitest';
import type { ProxyConnection } from './proxy-transport.js';
import { ProxyTelegramSessions } from './proxy-telegram-sessions.js';

it('tracks only owned thread identities and gates web approval on a connected authenticated channel', () => {
  const sessions = new ProxyTelegramSessions();
  const upstream = vi.fn((_data: string) => true);
  const connection: ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  sessions.attach(connection);
  const receive = (direction: 'client' | 'upstream', message: unknown) => connection.onMessage?.(direction, Buffer.from(JSON.stringify(message)), false);
  receive('upstream', { method: 'thread/started', params: { thread: { id: 'desktop', cwd: '/other' } } });
  expect(sessions.suppressCodexHook('desktop')).toBe(false);
  receive('client', { id: 1, method: 'thread/resume', params: { threadId: 'owned' } });
  receive('upstream', { id: 1, result: { thread: { id: 'owned', sessionId: 'hook-id', cwd: '/workspace', ephemeral: false } } });
  receive('client', { id: 2, method: 'thread/start', params: { cwd: '/workspace', ephemeral: true } });
  receive('upstream', { id: 2, result: { thread: { id: 'ephemeral-title', cwd: '/workspace', ephemeral: true } } });
  expect(sessions.snapshot().threads).toHaveLength(1);
  expect(sessions.suppressCodexHook('owned')).toBe(true);
  expect(sessions.suppressCodexHook('hook-id')).toBe(true);
  expect(sessions.snapshot().threads[0]).toMatchObject({ id: 'owned', cwd: '/workspace', native: true, status: 'open' });
  receive('upstream', { method: 'turn/started', params: { threadId: 'owned', turn: { id: 'turn' } } });
  receive('upstream', { method: 'thread/tokenUsage/updated', params: { threadId: 'owned', turnId: 'turn', tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 10 } } } });
  expect(sessions.snapshot().threads[0]).toMatchObject({ status: 'running', tokens: { input: 80, cacheRead: 20, output: 10 } });
  receive('upstream', { id: 55, method: 'item/commandExecution/requestApproval', params: { threadId: 'owned', turnId: 'turn', itemId: 'item', kind: 'command', command: 'pwd', cwd: '/workspace', availableDecisions: ['accept', 'acceptForSession', 'decline'] } });
  const approval = sessions.snapshot().approvals[0];
  expect(approval.view.available).toEqual(['accept', 'acceptForSession', 'decline']);
  expect(sessions.decide('owned', approval.id, 'accept', approval.contextHash)).toBe('not_found');
  sessions.setWebAvailable(true);
  expect(sessions.decide('owned', approval.id, 'accept', 'incorrect')).toBe('not_found');
  expect(sessions.decide('owned', approval.id, 'accept', approval.contextHash)).toBe('submitted');
  expect(upstream).toHaveBeenCalledOnce();
  receive('client', { id: 55, result: { decision: 'decline' } });
  expect(upstream).toHaveBeenCalledOnce();
  connection.onClose?.();
  expect(sessions.suppressCodexHook('owned')).toBe(false);
  expect(sessions.suppressCodexHook('hook-id')).toBe(false);
  expect(sessions.snapshot().threads[0].status).toBe('disconnected');
});

it.each([true, false])('only intercepts permission requests for an experimental protocol with complete structure (verified=%s)', verified => {
  const sessions = new ProxyTelegramSessions();
  const upstream = vi.fn((_data: string) => true);
  const connection: ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  sessions.attach(connection);
  const receive = (direction: 'client' | 'upstream', message: unknown) => connection.onMessage?.(direction, Buffer.from(JSON.stringify(message)), false);
  receive('client', { id:1, method:'initialize', params:{ capabilities:{ experimentalApi:verified } } });
  receive('upstream', { id:1, result:{ userAgent:'Codex 0.180.0' } });
  const incomplete = receive('upstream', { id:54, method:'item/permissions/requestApproval', params:{ threadId:'owned', turnId:'turn', itemId:'item', cwd:'/workspace', permissions:{ fileSystem:{ entries:[{ path:{ type:'glob_pattern', pattern:'**' }, access:'read' }] } } } });
  expect(incomplete).toBeUndefined();
  expect(sessions.snapshot().approvals).toHaveLength(0);
  const result = receive('upstream', { id:55, method:'item/permissions/requestApproval', params:{ threadId:'owned', turnId:'turn', itemId:'item', cwd:'/workspace', permissions:{ fileSystem:{read:['/workspace/a']} } } });
  if (!verified) { expect(result).toBeUndefined(); expect(sessions.snapshot().approvals).toHaveLength(0); }
  else {
    expect(result).toBe(false);
    const approval = sessions.snapshot().approvals[0];
    sessions.telegramDelivery(approval.id, true);
    expect(sessions.permissionTelegram('owned', approval.id, 'grant', ['read:0'], 'stale', 'session')).toBe('not_found');
    expect(sessions.permissionTelegram('owned', approval.id, 'grant', ['write:0'], approval.contextHash, 'session')).toBe('invalid');
    expect(sessions.permissionTelegram('owned', approval.id, 'grant', ['read:0'], approval.contextHash, 'session')).toBe('submitted');
    expect(JSON.parse(upstream.mock.calls[0][0]).result).toEqual({ permissions:{fileSystem:{read:['/workspace/a'],write:null}}, scope:'session' });
    receive('client', { id:55, result:{ permissions:{}, scope:'turn' } });
    expect(upstream).toHaveBeenCalledOnce();
  }
  connection.onClose?.();
});
