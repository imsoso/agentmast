import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import type { DecisionAction } from '@agentdeck/shared';
import type { OnDecide } from './components/ApprovalList';
import { Header } from './components/Header';
import { Icon } from './components/Icon';
import { PhoneMock } from './components/PhoneMock';
import { SessionCard } from './components/SessionCard';
import { Toasts } from './components/Toasts';
import { TokenRace } from './components/TokenRace';
import { useDeck } from './ws';

export function App() {
  const { state, send, dismissToast } = useDeck();
  const [showPhone, setShowPhone] = useState(true);
  const [now, setNow] = useState(Date.now);
  const demo = state.mode === 'demo';
  const togglePhone = useCallback(() => setShowPhone(value => !value), []);
  const restart = useCallback(() => send({ type: 'demo_restart' }), [send]);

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

  const decide: OnDecide = (approvalId, action, text) => send({ type: 'decide', decision: { approvalId, action, text } });
  const decideFromPhone = (approvalId: string, action: DecisionAction, text?: string) =>
    send({ type: 'decide', source: 'phone_mock', decision: { approvalId, action, text } });

  const sessions = state.order.map(id => state.sessions[id]);
  const datasets = Object.values(state.datasets);
  const dataset = datasets.find(item => item.metric === 'cost_usd' && item.measured)
    ?? datasets.find(item => item.metric === 'cost_usd')
    ?? datasets[0];

  return (
    <MotionConfig reducedMotion="user">
      <Header mode={state.mode} connected={state.connected} sessions={sessions} showPhone={showPhone} onTogglePhone={togglePhone} onRestart={restart} />
      <main className="deck-grid">
        <section aria-labelledby="sessions-title" className="min-w-0">
          <div className="mb-4 flex items-baseline justify-between gap-3 border-b border-zinc-800/80 pb-3.5">
            <h2 id="sessions-title" className="text-2xl font-semibold tracking-tight">Sessions</h2>
            <span className="tabular font-mono text-xs text-zinc-400">{sessions.length} total</span>
          </div>
          {sessions.length ? (
            <div className="session-grid">
              {sessions.map(session => (
                <SessionCard key={session.id} session={session}
                  approvals={session.pendingApprovalIds.flatMap(id => state.approvals[id] ? [state.approvals[id]] : [])}
                  connected={state.connected} now={now} onDecide={decide} />
              ))}
            </div>
          ) : (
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
        </section>

        <aside aria-label="Usage and approval preview" className="min-w-0 space-y-4">
          <TokenRace key={dataset?.id} dataset={dataset} t={dataset ? state.raceT[dataset.id] ?? (demo ? 0 : undefined) : undefined} />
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
