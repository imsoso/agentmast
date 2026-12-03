import { describe, expect, it, vi } from 'vitest';
import type { ApprovalRequest, Session } from '@agentdeck/shared';
import { ApprovalNotifications } from './approval-notifications.js';

const session = (count: number, lastEventAt = 100): Session => ({
  id: 's', kind: 'codex', status: 'running', title: 'Private question', cwd: '/private/project',
  startedAt: 100, lastEventAt, pendingInputCount: count || undefined, pendingApprovalIds: [], tokens: {},
});
const approval: ApprovalRequest = {
  id: 'a', sessionId: 's', risk: 'unrated', origin: 'codex', summary: 'Private command',
  detail: { tool: 'Bash', command: 'secret' }, createdAt: 1, expiresAt: 1000,
};
function setup() {
  const notices: Array<{ title: string; options: NotificationOptions; close: ReturnType<typeof vi.fn>; onclick?: () => void; onclose?: () => void; onerror?: () => void }> = [];
  const notifications = new ApprovalNotifications((title, options) => {
    const item = { title, options, close: vi.fn() }; notices.push(item); return item as unknown as Notification;
  });
  return { notices, notifications, approvalClick: vi.fn(), sessionClick: vi.fn() };
}

describe('desktop notifications', () => {
  it('notifies an input episode once, re-notifies additional questions and closes after the answer', () => {
    const { notices, notifications, approvalClick, sessionClick } = setup();
    const sync = (count: number, now = 200, connected = true) => notifications.sync({}, { s: session(count) }, now, connected, approvalClick, sessionClick);
    sync(1, 200, false); expect(notices).toHaveLength(0);
    sync(1); sync(1); expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ title: 'AgentMast · Input needed', options: { body: 'Codex · project — Open Codex to answer.' } });
    expect(JSON.stringify(notices[0].options)).not.toMatch(/Private question|\/private/);
    notices[0].onclick?.(); expect(sessionClick).toHaveBeenCalledWith('s');
    sync(2); expect(notices).toHaveLength(2);
    sync(1); sync(0); expect(notices[1].close).toHaveBeenCalled();
    sync(1); expect(notices).toHaveLength(3);
    sync(1, 600101); expect(notices[2].close).toHaveBeenCalled();
  });

  it('keeps approval notifications distinct, private and deduplicated', () => {
    const { notices, notifications, approvalClick, sessionClick } = setup();
    notifications.sync({ a: approval }, { s: session(0) }, 200, true, approvalClick, sessionClick);
    notifications.sync({ a: approval }, { s: session(0) }, 200, true, approvalClick, sessionClick);
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe('AgentMast · Approval needed');
    expect(JSON.stringify(notices[0].options)).not.toMatch(/secret|Private command/);
    notices[0].onclick?.(); expect(approvalClick).toHaveBeenCalledWith('a');
    notifications.sync({}, { s: session(0) }, 200, true, approvalClick, sessionClick);
    expect(notices[0].close).toHaveBeenCalled();
  });

  it('notifies native approval once and closes it when the session resumes', () => {
    const { notices, notifications, approvalClick, sessionClick } = setup();
    const native = { ...session(0), status: 'waiting_terminal' as const };
    notifications.sync({}, { s: native }, 200, true, approvalClick, sessionClick);
    notifications.sync({}, { s: native }, 201, true, approvalClick, sessionClick);
    expect(notices).toHaveLength(1);
    expect(notices[0].title).toBe('AgentMast · Approval needed');
    notices[0].onclick?.(); expect(sessionClick).toHaveBeenCalledWith('s');
    notifications.sync({}, { s: session(0) }, 202, true, approvalClick, sessionClick);
    expect(notices[0].close).toHaveBeenCalled();
    notifications.sync({}, { s: native }, 203, true, approvalClick, sessionClick);
    expect(notices).toHaveLength(2);
  });

  it('reports asynchronous browser delivery failures for an active notification', () => {
    const { notices, notifications, approvalClick, sessionClick } = setup();
    const onError = vi.fn();
    notifications.sync({ a: approval }, { s: session(0) }, 200, true, approvalClick, sessionClick, onError);
    notices[0].onerror?.();
    expect(onError).toHaveBeenCalledOnce();
    notifications.sync({}, { s: session(0) }, 201, true, approvalClick, sessionClick, onError);
    notices[0].onerror?.();
    expect(onError).toHaveBeenCalledOnce();
  });


  it('sends a privacy-safe test notification and reports delivery errors', () => {
    const { notices, notifications } = setup();
    const error = vi.fn();
    expect(notifications.test(error)).toBe(true);
    expect(notices[0].title).toBe('AgentMast · Test notification');
    expect(JSON.stringify(notices[0].options)).not.toMatch(/session|project|command/i);
    notices[0].onerror?.();
    expect(error).toHaveBeenCalledOnce();
  });

});
