import { useState } from 'react';
import type { Session } from '@agentdeck/shared';
import type { useApprovalNotifications } from '../approval-notifications';
import { isSessionDone } from '../format';
import type { DeckState } from '../ws';
import { Icon } from './Icon';

export function Header({ mode, connected, sessions, showPhone, onTogglePhone, onRestart, notifications, onPair, managedConnected }: {
  mode: DeckState['mode'];
  connected: boolean;
  sessions: Session[];
  showPhone: boolean;
  onTogglePhone: () => void;
  onRestart: () => void;
  notifications: ReturnType<typeof useApprovalNotifications>;
  onPair: () => void;
  managedConnected: boolean;
}) {
  const [showNotificationHelp, setShowNotificationHelp] = useState(false);
  const stats = [
    { label: 'Running', count: sessions.filter(session => session.status === 'running').length, dot: 'bg-emerald-400', text: 'text-emerald-300' },
    { label: 'Waiting', count: sessions.filter(session => session.status.startsWith('waiting_') || (session.status !== 'running' && session.pendingInputCount)).length, dot: 'bg-amber-400', text: 'text-amber-300' },
    { label: 'Done', count: sessions.filter(session => isSessionDone(session.status) && !session.pendingInputCount).length, dot: 'bg-violet-400', text: 'text-violet-300' },
  ];

  return (
    <header className="deck-header">
      <div className="deck-header-inner">
        <div className="flex items-center gap-2.5">
          <span aria-hidden="true" className="brand-mark"><i /><i /><i /><i /></span>
          <h1 className="text-xl font-semibold tracking-tight">AgentMast</h1>
        </div>
        <ul className="status-strip" aria-label="Session status counts">
          {stats.map(stat => (
            <li key={stat.label} className="flex items-center gap-2 whitespace-nowrap px-2.5 py-1.5 text-xs text-zinc-300 sm:px-3.5">
              {stat.label === 'Done' ? <Icon name="check" className="size-3.5 text-violet-300" /> : <span aria-hidden="true" className={`size-1.5 rounded-full ${stat.dot}`} />}
              <span className={`tabular font-mono font-semibold ${stat.text}`}>{stat.count}</span> {stat.label}
            </li>
          ))}
        </ul>
        <div className="header-controls flex min-w-0 flex-wrap items-center justify-end gap-2.5">
          <span className={`rounded-md border px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider ${mode === 'demo' ? 'border-amber-400/25 bg-amber-400/10 text-amber-200' : 'border-emerald-400/25 bg-emerald-400/10 text-emerald-200'}`}>{mode}</span>
          <span role="status" className="flex items-center gap-1.5 text-xs text-zinc-300">
            <span className={`size-1.5 rounded-full ${connected ? 'bg-emerald-400' : 'bg-zinc-500'}`} aria-hidden="true" />
            {connected ? 'Connected' : 'Offline'}
          </span>
          {mode === 'live' && <button type="button" className="deck-button" onClick={onPair} disabled={!connected}>
            {managedConnected ? 'Codex paired' : 'Pair Codex'}
          </button>}
          {mode === 'live' && notifications.supported && (
            <button type="button" className="deck-button" aria-pressed={notifications.active} aria-label="Desktop notifications"
              disabled={notifications.blocked || notifications.requesting} onClick={() => void notifications.toggle()}
              title={notifications.blocked ? 'Allow notifications in your browser’s site settings.'
                : notifications.active ? 'Turn off desktop notifications' : 'Turn on desktop notifications'}>
              <Icon name="bell" className={`size-3.5 ${notifications.active ? 'text-emerald-300' : ''}`} />
              {notifications.blocked ? 'Notifications blocked' : notifications.requesting ? 'Checking permission…'
                : notifications.failed ? 'Retry notifications' : notifications.active ? 'Notifications on' : 'Notifications off'}
            </button>
          )}
          {mode === 'live' && notifications.active && (
            <button type="button" className="deck-button" onClick={() => { notifications.test(); setShowNotificationHelp(true); }}
              title="Send a test desktop notification">Test notification</button>
          )}
          {mode === 'live' && showNotificationHelp && (
            <p role="status" className="w-full text-xs text-zinc-400">
              If no notification appears, check browser and system notification permissions, Focus or Do Not Disturb, and screen-sharing settings. The browser cannot confirm whether the system displayed it.
            </p>
          )}
          {mode === 'demo' && (
            <div className="flex items-center gap-1.5">
              <button type="button" className="deck-button" aria-label="Toggle phone preview" aria-pressed={showPhone} aria-keyshortcuts="P" onClick={onTogglePhone}>
                <Icon name="phone" className={`size-3.5 ${showPhone ? 'text-sky-300' : ''}`} /> <kbd>P</kbd>
              </button>
              <button type="button" className="deck-button" aria-label="Restart demo" aria-keyshortcuts="R" onClick={onRestart} disabled={!connected}>
                <Icon name="restart" className="size-3.5" /> <kbd>R</kbd>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
