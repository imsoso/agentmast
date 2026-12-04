import { useEffect, useId, useState } from 'react';
import { describePermissionSuggestion, MAX_APPROVAL_REPLY_LENGTH, type ApprovalRequest, type DecisionAction } from '@agentdeck/shared';
import { KIND_LABEL, RISK_STYLE } from '../format';
import { approvalShortcut } from '../approval-shortcuts';
import { Icon } from './Icon';
import { ManagedApprovalCard, type ManagedApproval } from './ManagedApproval';

export type OnDecide = (id: string, action: DecisionAction, text?: string, suggestionId?: string) => void;

const approvalAnchor = (id: string) => `approval-${id}`;

function ApprovalItem({ approval, connected, onDecide, shortcutActive }: {
  approval: ApprovalRequest;
  connected: boolean;
  onDecide: OnDecide;
  shortcutActive: boolean;
}) {
  const [replying, setReplying] = useState(false);
  const [draft, setDraft] = useState('');
  const native = approval.origin ? KIND_LABEL[approval.origin] : undefined;
  const detail = approval.detail.command ?? approval.detail.filePath ?? approval.detail.tool;

  useEffect(() => {
    if (!connected || !shortcutActive) return;
    const keydown = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const editable = !!target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
      const action = approvalShortcut(event, editable, !!native);
      if (!action || (action === 'reply' && approval.origin === 'antigravity')) return;
      event.preventDefault();
      if (action === 'reply') setReplying(true);
      else onDecide(approval.id, action);
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [approval.id, connected, native, onDecide, shortcutActive]);

  const badge = (number: number) => (
    <kbd aria-hidden="true" className={`approval-key ${shortcutActive && connected ? 'approval-key-active' : 'approval-key-inactive'}`}>{number}</kbd>
  );

  return (
    <div id={approvalAnchor(approval.id)} tabIndex={-1} className="rounded-xl border border-amber-500/25 bg-amber-400/[0.045] p-3.5 focus-visible:outline-2 focus-visible:outline-amber-400">
      <div className="flex items-start gap-2.5">
        <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${RISK_STYLE[approval.risk]}`}>
          {native ? 'Native' : approval.risk}
        </span>
        <p className="min-w-0 break-words text-sm font-medium text-amber-100">{approval.summary}</p>
      </div>
      {approval.detail.description && <p className="mt-2 break-words text-xs text-zinc-300">{approval.detail.description}</p>}
      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-xs leading-5 text-zinc-300"><code>{approval.detail.diffPreview && native ? approval.detail.diffPreview : detail}</code></pre>
      {approval.detail.context && (
        <details open={!!approval.permissionSuggestions?.length || approval.origin === 'antigravity'} className="mt-2 rounded-md border border-zinc-700/70 px-2.5 py-1.5 text-xs text-zinc-300">
          <summary className="cursor-pointer">{approval.detail.command || approval.detail.diffPreview ? 'Additional request details' : 'Tool arguments'}</summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono">{approval.detail.context}</pre>
        </details>
      )}
      {approval.permissionSuggestions?.map((suggestion, index) => <div key={suggestion.id} className="mt-2 rounded-md border border-zinc-700/70 p-2 text-xs text-zinc-300">
        <p>Suggested permission update {index + 1}: {describePermissionSuggestion(suggestion.display)}</p>
        <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono">{suggestion.display}</pre>
      </div>)}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={!connected} className="deck-button deck-button-approve" aria-keyshortcuts={shortcutActive && connected ? '1' : undefined} onClick={() => onDecide(approval.id, 'approve')}>{badge(1)} Approve</button>
        {approval.permissionSuggestions?.map((suggestion, index) => <button key={suggestion.id} type="button" disabled={!connected} className="deck-button" onClick={() => onDecide(approval.id, 'approve', undefined, suggestion.id)}>Approve update {index + 1}</button>)}
        <button type="button" disabled={!connected} className="deck-button" aria-keyshortcuts={shortcutActive && connected ? '2' : undefined} onClick={() => onDecide(approval.id, 'reject')}>{badge(2)} Reject</button>
        {approval.origin !== 'antigravity' && <button type="button" disabled={!connected} className="deck-button" aria-keyshortcuts={shortcutActive && connected ? '3' : undefined} aria-expanded={replying} onClick={() => setReplying(value => !value)}>
          {badge(3)} <Icon name="reply" className="size-3.5" /> Reply
        </button>}
        {native && <button type="button" disabled={!connected} className="deck-button" aria-keyshortcuts={shortcutActive && connected ? '4' : undefined} onClick={() => onDecide(approval.id, 'defer')}>{badge(4)} Use {native}</button>}
      </div>
      {native && <p className="mt-2 text-xs text-zinc-400">For other permission options, select Use {native}.</p>}
      {replying && (
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          const text = draft.trim();
          if (text && connected) onDecide(approval.id, 'reply', text);
        }}>
          <textarea autoFocus rows={2} maxLength={MAX_APPROVAL_REPLY_LENGTH} aria-label="Reply to agent"
            placeholder={native ? `Decline and tell ${native} what to change` : 'Tell the agent what to change'} value={draft} onChange={event => setDraft(event.target.value)}
            className="min-w-36 grow rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-sm text-zinc-100 placeholder:text-zinc-400" />
          <button disabled={!connected || !draft.trim()} className="deck-button deck-button-approve">Send reply</button>
        </form>
      )}
    </div>
  );
}

export function ApprovalList({ approvals, connected, onDecide, shortcutApprovalId, focusedApproval, onApprovalFocused, managedApprovals = [], managedBusy = false, onManagedDecide }: {
  approvals: ApprovalRequest[];
  connected: boolean;
  onDecide: OnDecide;
  shortcutApprovalId?: string;
  focusedApproval?: string;
  onApprovalFocused?: () => void;
  managedApprovals?: ManagedApproval[];
  managedBusy?: boolean;
  onManagedDecide?: (id: string, decision: string, contextHash?: string, selection?: string[], scope?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const stackId = useId();
  const ordered = approvals.slice().sort((a, b) => b.createdAt - a.createdAt || (a.id === shortcutApprovalId ? -1 : b.id === shortcutApprovalId ? 1 : 0));
  const [first, ...later] = ordered;
  const focusLater = !!focusedApproval && later.some(approval => approval.id === focusedApproval);
  const focusMatch = !!focusedApproval && (first?.id === focusedApproval || focusLater);
  const showLater = expanded || focusLater;

  useEffect(() => {
    if (!focusedApproval || !focusMatch) return;
    const target = document.getElementById(approvalAnchor(focusedApproval));
    if (!target) return;
    if (focusLater) setExpanded(true);
    target.scrollIntoView({ block: 'center' });
    target.focus({ preventScroll: true });
    onApprovalFocused?.();
  }, [focusedApproval, focusMatch, focusLater, onApprovalFocused]);

  if (!first && !managedApprovals.length) return null;

  return (
    <div className="mt-4">
      {managedApprovals.map(approval => <ManagedApprovalCard key={approval.id} approval={approval} busy={managedBusy || !connected} onDecide={(decision, contextHash, selection, scope) => onManagedDecide?.(approval.id, decision, contextHash, selection, scope)} />)}
      {first && <ApprovalItem key={first.id} approval={first} connected={connected} onDecide={onDecide} shortcutActive={first.id === shortcutApprovalId} />}
      {later.length > 0 && (
        <>
          <button type="button" aria-expanded={showLater} aria-controls={stackId} className="approval-stack" onClick={() => setExpanded(value => !value)}>
            <Icon name="layers" className="size-4" />
            <span>{showLater ? 'Show only the latest approval' : `+${later.length} more ${later.length === 1 ? 'approval' : 'approvals'}`}</span>
            <Icon name="chevron" className={`ml-auto size-4 transition-transform ${showLater ? 'rotate-180' : ''}`} />
          </button>
          <div id={stackId} hidden={!showLater} className="mt-2.5 space-y-2.5">
            {showLater && later.map(approval => <ApprovalItem key={approval.id} approval={approval} connected={connected} onDecide={onDecide} shortcutActive={approval.id === shortcutApprovalId} />)}
          </div>
        </>
      )}
    </div>
  );
}
