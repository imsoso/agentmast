import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import type { DecisionAction, Session } from '@agentdeck/shared';
import type { OnDecide } from './components/ApprovalList';
import { ManagedCodex } from './components/ManagedCodex';
import { Header } from './components/Header';
import { Icon } from './components/Icon';
import { PhoneMock } from './components/PhoneMock';
import { SessionCard } from './components/SessionCard';
import { Toasts } from './components/Toasts';
import { TokenRace } from './components/TokenRace';
import { useApprovalNotifications } from './approval-notifications';
import { latestApproval } from './approval-shortcuts';
import { sessionSection } from './format';
import { useDeck } from './ws';
import { managedLayoutKey } from './managed-layout';
import { claimDashboardBootstrap } from './operator-bootstrap';

export function App() {
  const [operatorToken, setOperatorToken] = useState(() => {
    try { return window.sessionStorage.getItem('agentmast.operator-token') ?? ''; } catch { return ''; }
  });
  const { state, send, dismissToast } = useDeck(operatorToken);
  const [bootstrapError, setBootstrapError] = useState('');
  const [unsupportedApprovals, setUnsupportedApprovals] = useState<Record<string, boolean>>({});
  const requestCodexApprove = useCallback((id: string) => setUnsupportedApprovals(previous => ({ ...previous, [id]: true })), []);
  useEffect(() => {
    let cancelled = false;
    try { window.localStorage.removeItem('agentmast.operator-token'); } catch { /* storage may be unavailable */ }
    void claimDashboardBootstrap().then(token => {
      if (cancelled || !token) return;
      try { window.sessionStorage.setItem('agentmast.operator-token', token); } catch { /* memory-only */ }
      setOperatorToken(token);
      setBootstrapError('');
      try {
        const channel = new BroadcastChannel('agentmast.operator-auth');
        channel.postMessage({ type: 'token', token });
        channel.close();
      } catch { /* BroadcastChannel optional */ }
    }).catch(error => { if (!cancelled) setBootstrapError(error instanceof Error ? error.message : 'Authorization failed.'); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (typeof BroadcastChannel !== 'function') return;
    const channel = new BroadcastChannel('agentmast.operator-auth');
    channel.onmessage = event => {
      const data = event.data as { type?: unknown; token?: unknown } | undefined;
      if (data?.type === 'request_token' && operatorToken && state.authorized !== false) {
        channel.postMessage({ type: 'token', token: operatorToken });
      } else if (data?.type === 'token' && typeof data.token === 'string' && data.token && data.token !== operatorToken) {
        try { window.sessionStorage.setItem('agentmast.operator-token', data.token); } catch { /* memory-only */ }
        setOperatorToken(data.token);
        setBootstrapError('');
      }
    };
    if (!operatorToken && !window.location.hash.includes('token=')) {
      channel.postMessage({ type: 'request_token' });
    }
    return () => channel.close();
  }, [operatorToken, state.authorized]);
  const [showPhone, setShowPhone] = useState(true);
  const [now, setNow] = useState(Date.now);
  const [focusedApproval, setFocusedApproval] = useState<string>();
  const openApproval = useCallback((id: string) => {
    window.focus();
    setFocusedApproval(id);
  }, []);
  const openSession = useCallback((id: string) => {
    window.focus();
    const card = document.getElementById(`session-${id}`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card?.focus({ preventScroll: true });
  }, []);
  const clearApprovalFocus = useCallback(() => setFocusedApproval(undefined), []);
  const notifications = useApprovalNotifications(state, now, openApproval, openSession);
  const demo = state.mode === 'demo';
  const togglePhone = useCallback(() => setShowPhone(value => !value), []);
  const restart = useCallback(() => send({ type: 'demo_restart' }), [send]);

  useEffect(() => {
    if (state.mode !== 'live' || state.authorized !== false || !operatorToken) return;
    try { window.sessionStorage.removeItem('agentmast.operator-token'); } catch { /* memory-only */ }
    setOperatorToken('');
    setBootstrapError('Authorization expired or invalid. Run agentmast open to authorize this dashboard.');
  }, [state.mode, state.authorized, operatorToken]);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    if (!demo) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input, textarea, select'))) return;
      if (event.key.toLowerCase() === 'r') restart();
      if (event.key.toLowerCase() === 'p') togglePhone();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [demo, restart, togglePhone]);

  const decide: OnDecide = (approvalId, action, text, suggestionId) => send({ type: 'decide', decision: { approvalId, action, text, suggestionId } });
  const decideFromPhone = (approvalId: string, action: DecisionAction, text?: string) =>
    send({ type: 'decide', source: 'phone_mock', decision: { approvalId, action, text } });

  const sessions = state.order.map(id => state.sessions[id]);
  const groups: Record<ReturnType<typeof sessionSection>, Session[]> = { active: [], inactive: [], completed: [] };
  for (const session of sessions) {
    groups[demo ? 'active' : sessionSection(session, now)].push(session);
  }
  const sections = [
    { title: 'Completed sessions', sessions: groups.completed },
    { title: 'Inactive sessions', sessions: groups.inactive },
  ];

  const shortcutApproval = state.connected ? latestApproval(Object.values(state.approvals), state.sessions, now) : undefined;

  const renderSession = (session: Session) => (
    <SessionCard key={session.id} session={session}
      approvals={session.pendingApprovalIds.flatMap(id => state.approvals[id] ? [state.approvals[id]] : [])}
      inputRequests={Object.values(state.inputRequests).filter(request => request.sessionId === session.id)}
      onAnswerInput={(id, answers) => send({ type: 'answer_input', id, answers })}
      shortcutApprovalId={shortcutApproval?.id}
      connected={state.connected} now={now} compact={!demo} onDecide={decide}
      focusedApproval={focusedApproval} onApprovalFocused={clearApprovalFocus}
      onCodexApprove={demo ? undefined : requestCodexApprove} codexApproveUnavailable={!!unsupportedApprovals[session.id]} />
  );
  const datasets = Object.values(state.datasets);
  const dataset = datasets.find(item => item.metric === 'cost_usd' && item.measured)
    ?? datasets.find(item => item.metric === 'cost_usd')
    ?? datasets[0];

  return (
    <MotionConfig reducedMotion="user">
      <Header mode={state.mode} connected={state.connected} sessions={[...groups.active, ...groups.completed]} showPhone={showPhone}
        onTogglePhone={togglePhone} onRestart={restart} notifications={notifications} />
      {bootstrapError && <p role="alert" className="px-4 text-sm text-amber-300">{bootstrapError}</p>}
      {state.mode === 'live' && (!operatorToken || state.authorized === false) && !bootstrapError && (
        <p role="status" className="px-4 text-sm text-amber-300">Authorization required or expired. Run <code>agentmast open</code> to authorize this dashboard.</p>
      )}
      <main className="deck-grid" data-mode={state.mode}>
        <section aria-labelledby="sessions-title" className="min-w-0">
          <div className="mb-4 flex items-baseline justify-between gap-3 border-b border-zinc-800/80 pb-3.5">
            <h2 id="sessions-title" className="text-2xl font-semibold tracking-tight">Sessions</h2>
            <span className="tabular font-mono text-xs text-zinc-400">{sessions.length} total</span>
          </div>
          {groups.active.length > 0 && <div className="session-grid">{groups.active.map(renderSession)}</div>}
          {sections.map(({ title, sessions }) => sessions.length > 0 && (
            <details key={title} className="group panel mt-4 rounded-xl px-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3 text-sm font-medium text-zinc-300 focus-visible:outline-2 focus-visible:outline-emerald-400 [&::-webkit-details-marker]:hidden">
                <span>{title} <span className="ml-1 font-mono text-zinc-400">{sessions.length}</span></span>
                <Icon name="chevron" className="size-4 group-open:rotate-180" />
              </summary>
              <div className="session-grid pb-4">{sessions.map(renderSession)}</div>
            </details>
          ))}
          {!sessions.length && (
            <div className="panel flex min-h-64 items-center justify-center rounded-2xl border-dashed p-6 text-center">
              <div className="max-w-xs">
                <span className="mx-auto mb-4 grid size-11 place-items-center rounded-xl border border-zinc-700 bg-zinc-800/70 text-emerald-300"><Icon name="terminal" className="size-5" /></span>
                <h3 className="text-base font-semibold">{state.connected ? demo ? 'Waiting for the demo' : 'No sessions yet' : 'Connecting to AgentMast'}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-zinc-400">
                  {state.connected ? demo ? 'Sessions will appear when playback starts.' : <>Run <code className="font-mono text-zinc-200">agentmast install-hooks</code> for Claude Code. Add <code className="font-mono text-zinc-200">--codex</code>, <code className="font-mono text-zinc-200">--zcode</code> or <code className="font-mono text-zinc-200">--antigravity</code> for the corresponding agent.</>
                    : <>Start the local daemon with <code className="font-mono text-zinc-200">agentmast up</code> if it is offline.</>}
                </p>
              </div>
            </div>
          )}
          {!demo && <ManagedCodex token={operatorToken}
            cards={Object.fromEntries(sessions.filter(session => session.managedThreadId).map(session => [session.managedThreadId!, session.id]))}
            layoutKey={managedLayoutKey(groups)} />}
        </section>

        <aside aria-label="Usage and approval preview" className="min-w-0 space-y-4">
          <TokenRace key={dataset?.id} dataset={dataset} liveSessions={demo ? undefined : sessions}
            t={dataset ? state.raceT[dataset.id] ?? (demo ? 0 : undefined) : undefined} />
          <AnimatePresence initial={false}>
            {demo && showPhone && (
              <motion.div key="phone" initial={{ opacity: 0, y: 16, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 12, scale: 0.98 }} transition={{ duration: 0.22 }} className="origin-top">
                <PhoneMock messages={state.phone} replayReply={state.demoReply} connected={state.connected} onDecide={decideFromPhone} />
              </motion.div>
            )}
          </AnimatePresence>
        </aside>
      </main>
      <Toasts toasts={state.toasts} onDismiss={dismissToast} />
    </MotionConfig>
  );
}
