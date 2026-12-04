import { Fragment, useState } from 'react';

type Change = { path: string; operation: string; movePath?: string; diff: string };
export type ManagedApproval = { id: string; threadId: string; contextHash?: string; status: 'pending' | 'submitting' | 'expiring'; view: { kind: 'command' | 'file' | 'permission'; command?: string; cwd?: string; reason?: string; environmentId?: string; execPolicyPrefix?: string[]; sessionAvailable?: boolean; choices?: Array<{ id: string; kind: 'network' | 'read' | 'write'; path?: string }>; contextComplete: boolean; network?: { host: string; protocol: string }; changes?: Change[]; available: string[] } };

export function ManagedApprovalCard({ approval, busy, onDecide }: { approval: ManagedApproval; busy: boolean; onDecide: (decision: string, contextHash?: string, selection?: string[], scope?: string) => void }) {
  if (approval.view.kind === 'permission') return <PermissionApprovalCard approval={approval} busy={busy} onDecide={onDecide} />;
  const canApprove = approval.view.contextComplete && (approval.view.kind !== 'file' || !!approval.contextHash);
  const canAllowPrefix = approval.view.kind === 'command' && !!approval.view.execPolicyPrefix && !!approval.contextHash && canApprove;
  const prefixButton = canAllowPrefix && <button disabled={busy || approval.status !== 'pending'} className="deck-button" onClick={() => onDecide('acceptPrefix', approval.contextHash)}>Allow similar persistently</button>;
  return <div className="space-y-2 rounded-xl border border-amber-500/25 bg-amber-400/[0.045] p-3.5 text-xs leading-5 text-zinc-300">
    <strong className="text-sm font-medium text-amber-100">{approval.view.kind === 'file' ? 'File change approval' : 'Command approval'} · {approval.status}</strong>
    {approval.view.cwd && <p>Working directory: <code className="break-all">{approval.view.cwd}</code></p>}
    {approval.view.environmentId && <p>Environment: <code className="break-all">{approval.view.environmentId}</code></p>}
    {approval.view.reason && <p className="whitespace-pre-wrap break-words">{approval.view.reason}</p>}
    {approval.view.command && <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950 p-2 font-mono text-xs leading-5">{approval.view.command}</pre>}
    {approval.view.changes?.map(change => <div key={change.path}><p className="break-all">{change.movePath ? 'move' : change.operation}: <code>{change.path}</code>{change.movePath && <> → <code>{change.movePath}</code></>}</p><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950 p-2 font-mono text-xs leading-5">{change.diff}</pre></div>)}
    {approval.view.network && <p className="break-all">Network: {approval.view.network.protocol} · {approval.view.network.host}</p>}
    {approval.view.kind === 'command' && approval.view.available.includes('acceptForSession') && approval.contextHash && canApprove && <p>{approval.view.network ? 'Session approval allows this host for this conversation.' : 'Session approval allows this command for this session.'}</p>}
    {approval.view.kind === 'command' && approval.view.execPolicyPrefix && approval.contextHash && canApprove && <div>
      <p>Persistent Codex rule: allow future commands beginning with this exact prefix, across sessions until removed:</p>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950 p-2 font-mono text-xs leading-5">{JSON.stringify(approval.view.execPolicyPrefix)}</pre>
    </div>}
    {!canApprove && <p>Approval is unavailable because the full context is missing.</p>}
    <div className="flex flex-wrap gap-2">{!approval.view.available.includes('accept') && prefixButton}{approval.view.available.filter(choice => (!['accept', 'acceptForSession'].includes(choice) || canApprove) && (choice !== 'acceptForSession' || !!approval.contextHash)).map(choice => <Fragment key={choice}><button disabled={busy || approval.status !== 'pending'} className="deck-button" onClick={() => onDecide(choice, approval.contextHash)}>{choice === 'acceptForSession' ? approval.view.kind === 'file' ? 'Allow these files for this session' : approval.view.network ? 'Allow host for session' : 'Allow command for session' : ({ accept: 'Allow once', decline: 'Deny', cancel: 'Cancel' } as Record<string, string>)[choice]}</button>{choice === 'accept' && prefixButton}</Fragment>)}</div>
  </div>;
}

function PermissionApprovalCard({ approval, busy, onDecide }: { approval: ManagedApproval; busy: boolean; onDecide: (decision: string, contextHash?: string, selection?: string[], scope?: string) => void }) {
  const [selected, setSelected] = useState<string[]>([]);
  const choices = approval.view.choices ?? [];
  const canGrant = approval.view.contextComplete && !!approval.contextHash && selected.length > 0 && approval.view.available.includes('grant');
  return <div className="space-y-2 rounded-xl border border-amber-500/25 bg-amber-400/[0.045] p-3.5 text-xs leading-5 text-zinc-300">
    <strong className="text-sm font-medium text-amber-100">Permission request · {approval.status}</strong>
    {approval.view.cwd && <p>Working directory: <code className="break-all">{approval.view.cwd}</code></p>}
    {approval.view.environmentId && <p>Environment: <code className="break-all">{approval.view.environmentId}</code></p>}
    {approval.view.reason && <p className="whitespace-pre-wrap break-words">{approval.view.reason}</p>}
    {approval.view.contextComplete ? choices.map(choice => <label key={choice.id} className="flex items-start gap-2">
      <input type="checkbox" checked={selected.includes(choice.id)} disabled={busy || approval.status !== 'pending'} onChange={event => {
        const checked = event.target.checked;
        setSelected(previous => checked ? [...previous, choice.id] : previous.filter(id => id !== choice.id));
      }} />
      <span className="break-all">{choice.kind === 'network' ? 'Network access' : `${choice.kind === 'read' ? 'Read' : 'Write'}: ${choice.path}`}</span>
    </label>) : <p>Permission details are incomplete; granting is unavailable.</p>}
    <p className="text-xs text-zinc-400">{approval.view.sessionAvailable ? 'Choose whether selected permissions apply to this turn or the rest of this session.' : 'Selected permissions apply to this turn only.'}</p>
    <div className="flex gap-2">
      <button disabled={busy || approval.status !== 'pending' || !canGrant} className="deck-button" onClick={() => onDecide('grant', approval.contextHash, selected, 'turn')}>Grant selected for this turn</button>
      {approval.view.sessionAvailable && <button disabled={busy || approval.status !== 'pending' || !canGrant} className="deck-button" onClick={() => onDecide('grant', approval.contextHash, selected, 'session')}>Grant selected for this session</button>}
      {approval.view.available.includes('decline') && <button disabled={busy || approval.status !== 'pending'} className="deck-button" onClick={() => onDecide('decline')}>Deny all</button>}
    </div>
  </div>;
}
