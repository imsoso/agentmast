import { useEffect, useState } from 'react';
import type { ApprovalRequest, Session } from '@agentdeck/shared';
import { KIND_LABEL, sessionSection } from './format';
import type { DeckState } from './ws';

const preferenceKey = 'agentmast.approval-notifications';

function readPreference() {
  try { return window.localStorage.getItem(preferenceKey) === 'on'; }
  catch { return false; }
}

export class ApprovalNotifications {
  private shown = new Map<string, Notification>();
  private seen = new Map<string, number>();
  private inputShown = new Map<string, Notification>();
  private inputSeen = new Map<string, number>();
  private nativeShown = new Map<string, Notification>();
  private nativeSeen = new Set<string>();

  constructor(private notify = (title: string, options: NotificationOptions) => new Notification(title, options)) {}

  sync(approvals: Record<string, ApprovalRequest>, sessions: Record<string, Session>, now: number, connected: boolean, open: (id: string) => void, openSession: (id: string) => void, onError: () => void = () => {}) {
    for (const [id, notification] of this.shown) {
      if (!approvals[id] || approvals[id].expiresAt <= now) {
        this.shown.delete(id);
        notification.close();
      }
    }
    for (const [id, expiresAt] of this.seen) if (expiresAt <= now) this.seen.delete(id);
    for (const [id, notification] of this.inputShown) {
      const session = sessions[id];
      if (!session?.pendingInputCount || sessionSection(session, now) !== 'active') {
        this.inputShown.delete(id);
        notification.close();
      }
    }
    for (const id of this.inputSeen.keys()) if (!sessions[id]?.pendingInputCount) this.inputSeen.delete(id);
    for (const [id, notification] of this.nativeShown) {
      if (sessions[id]?.status !== 'waiting_terminal') {
        this.nativeShown.delete(id);
        notification.close();
      }
    }
    for (const id of this.nativeSeen) if (sessions[id]?.status !== 'waiting_terminal') this.nativeSeen.delete(id);
    if (!connected) return;

    for (const approval of Object.values(approvals)) {
      if (approval.expiresAt <= now || this.seen.has(approval.id)) continue;
      const session = sessions[approval.sessionId];
      const agent = KIND_LABEL[approval.origin ?? session?.kind ?? 'generic'];
      const project = session?.cwd.split(/[/\\]+/).filter(Boolean).at(-1);
      try {
        const notification = this.notify('AgentMast · Approval needed', {
          body: project ? `${agent} · ${project}` : agent,
          tag: `agentmast-approval-${approval.id}`,
        });
        this.seen.set(approval.id, approval.expiresAt);
        this.shown.set(approval.id, notification);
        notification.onclick = () => {
          open(approval.id);
          notification.close();
        };
        notification.onclose = () => {
          if (this.shown.get(approval.id) === notification) this.shown.delete(approval.id);
        };
        notification.onerror = () => { if (this.shown.get(approval.id) === notification) onError(); };
      } catch {
        // A browser may expose Notification but reject non-persistent notifications.
        this.seen.set(approval.id, approval.expiresAt);
        return false;
      }
    }
    for (const session of Object.values(sessions)) {
      const count = session.pendingInputCount ?? 0;
      if (!count || sessionSection(session, now) !== 'active') continue;
      const previous = this.inputSeen.get(session.id) ?? 0;
      if (count <= previous) {
        this.inputSeen.set(session.id, count);
        continue;
      }
      const project = session.cwd.split(/[/\\]+/).filter(Boolean).at(-1);
      try {
        const agent = KIND_LABEL[session.kind];
        const location = project ? `${agent} · ${project}` : agent;
        const instruction = session.kind === 'claude-code' ? 'Check AgentMast or Claude Code.' : `Open ${agent} to answer.`;
        const notification = this.notify('AgentMast · Input needed', {
          body: `${location} — ${instruction}`,
          tag: `agentmast-input-${session.id}`,
        });
        this.inputShown.get(session.id)?.close();
        this.inputSeen.set(session.id, count);
        this.inputShown.set(session.id, notification);
        notification.onclick = () => { openSession(session.id); notification.close(); };
        notification.onclose = () => {
          if (this.inputShown.get(session.id) === notification) this.inputShown.delete(session.id);
        };
        notification.onerror = () => { if (this.inputShown.get(session.id) === notification) onError(); };
      } catch {
        return false;
      }
    }
    for (const session of Object.values(sessions)) {
      if (session.status !== 'waiting_terminal' || this.nativeSeen.has(session.id)) continue;
      const project = session.cwd.split(/[/\\]+/).filter(Boolean).at(-1);
      try {
        const notification = this.notify('AgentMast · Approval needed', {
          body: project ? `${KIND_LABEL[session.kind]} · ${project}` : KIND_LABEL[session.kind],
          tag: `agentmast-native-approval-${session.id}`,
        });
        this.nativeSeen.add(session.id);
        this.nativeShown.set(session.id, notification);
        notification.onclick = () => { openSession(session.id); notification.close(); };
        notification.onclose = () => {
          if (this.nativeShown.get(session.id) === notification) this.nativeShown.delete(session.id);
        };
        notification.onerror = () => { if (this.nativeShown.get(session.id) === notification) onError(); };
      } catch { return false; }
    }
    return true;
  }

  test(onError: () => void): boolean {
    try {
      const notification = this.notify('AgentMast · Test notification', {
        body: 'If you see this, desktop notifications are working.', tag: 'agentmast-test',
      });
      notification.onerror = onError;
      return true;
    } catch { return false; }
  }

  close() {
    for (const notification of this.shown.values()) notification.close();
    this.shown.clear();
    this.seen.clear();
    for (const notification of this.inputShown.values()) notification.close();
    this.inputShown.clear();
    this.inputSeen.clear();
    for (const notification of this.nativeShown.values()) notification.close();
    this.nativeShown.clear();
    this.nativeSeen.clear();
  }
}

export function useApprovalNotifications({ mode, connected, approvals, sessions }: DeckState, now: number, openApproval: (id: string) => void, openSession: (id: string) => void) {
  const supported = typeof window !== 'undefined' && window.isSecureContext && typeof Notification === 'function';
  const [permission, setPermission] = useState<NotificationPermission>(() => supported ? Notification.permission : 'denied');
  const [enabled, setEnabled] = useState(readPreference);
  const [requesting, setRequesting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notifications] = useState(() => new ApprovalNotifications());
  const active = supported && permission === 'granted' && enabled && !failed;

  useEffect(() => {
    if (!supported) return;
    const refreshPermission = () => setPermission(Notification.permission);
    const syncPreference = (event: StorageEvent) => {
      if (event.key === preferenceKey || event.key === null) setEnabled(readPreference());
    };
    window.addEventListener('focus', refreshPermission);
    window.addEventListener('storage', syncPreference);
    return () => {
      window.removeEventListener('focus', refreshPermission);
      window.removeEventListener('storage', syncPreference);
      notifications.close();
    };
  }, [supported, notifications]);

  useEffect(() => {
    if (!active || mode !== 'live') {
      notifications.close();
      return;
    }
    if (notifications.sync(approvals, sessions, now, connected, openApproval, openSession, () => setFailed(true)) === false) setFailed(true);
  }, [active, mode, connected, approvals, sessions, now, openApproval, openSession, notifications]);

  const toggle = async () => {
    if (!supported || requesting) return;
    if (!active) {
      setRequesting(true);
      try {
        const result = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
        setPermission(result);
        if (result !== 'granted') return;
        setFailed(false);
      } catch {
        setFailed(true);
        return;
      } finally {
        setRequesting(false);
      }
    }
    setEnabled(!active);
    try { window.localStorage.setItem(preferenceKey, active ? 'off' : 'on'); }
    catch { /* The opt-in still works for this tab without storage. */ }
  };

  const test = () => {
    if (active && !notifications.test(() => setFailed(true))) setFailed(true);
  };

  return { supported, active, test, blocked: permission === 'denied', requesting, failed, toggle };
}
