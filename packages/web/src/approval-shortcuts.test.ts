import { describe, expect, it } from 'vitest';
import type { ApprovalRequest, Session } from '@agentdeck/shared';
import { approvalShortcut, latestApproval } from './approval-shortcuts';

const key = (value: string, overrides = {}) => ({
  key: value, defaultPrevented: false, repeat: false, isComposing: false,
  altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...overrides,
});
const request = (id: string, sessionId: string, createdAt: number, expiresAt = 1000): ApprovalRequest => ({
  id, sessionId, createdAt, expiresAt, risk: 'unrated', summary: 'Approval', detail: { tool: 'Bash' }, origin: 'codex',
});
const session = (id: string, ids: string[], status: Session['status'] = 'waiting_approval'): Session => ({
  id, kind: 'codex', title: id, cwd: '', status, startedAt: 1, lastEventAt: 1, pendingApprovalIds: ids, tokens: {},
});

describe('approval shortcuts', () => {
  it('targets the newest live approval, switching back when it resolves or expires', () => {
    const a = request('a', 'first', 10);
    const b = request('b', 'second', 20);
    const c = request('c', 'first', 30, 40);
    const sessions = { first: session('first', ['a', 'c']), second: session('second', ['b']) };
    expect(latestApproval([a, b, c], sessions, 35)?.id).toBe('c');
    expect(latestApproval([a, b, c], sessions, 40)?.id).toBe('b');
    expect(latestApproval([a, b], { ...sessions, second: session('second', [], 'running') }, 35)?.id).toBe('a');
    expect(latestApproval([a, b], {}, 35)).toBeUndefined();
  });
  it('uses arrival order for equal timestamps', () => {
    const sessions = { first: session('first', ['a']), second: session('second', ['b']) };
    expect(latestApproval([request('a', 'first', 10), request('b', 'second', 10)], sessions, 20)?.id).toBe('b');
  });
  it('maps 1–4 to available actions and never intercepts typing or modified keys', () => {
    expect(['1', '2', '3', '4'].map(value => approvalShortcut(key(value), false, true))).toEqual(['approve', 'reject', 'reply', 'defer']);
    expect(approvalShortcut(key('4'), false, false)).toBeUndefined();
    expect(approvalShortcut(key('1'), true, true)).toBeUndefined();
    for (const flag of ['defaultPrevented', 'repeat', 'isComposing', 'altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      expect(approvalShortcut(key('1', { [flag]: true }), false, true)).toBeUndefined();
    }
  });
});
