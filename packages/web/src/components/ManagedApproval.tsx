type Change = { path: string; operation: string; diff: string };
export type ManagedApproval = { id: string; threadId: string; contextHash?: string; status: 'pending' | 'submitting' | 'expiring'; view: { kind: 'command' | 'file'; command?: string; cwd?: string; reason?: string; contextComplete: boolean; network?: { host: string; protocol: string }; changes?: Change[]; available: string[] } };

export function ManagedApprovalCard({ approval, busy, onDecide }: { approval: ManagedApproval; busy: boolean; onDecide: (decision: string, contextHash?: string) => void }) {
  const canApprove = approval.view.contextComplete && (approval.view.kind !== 'file' || !!approval.contextHash);
  return <div className="space-y-2 rounded border border-amber-500 p-3">
    <strong>{approval.view.kind === 'file' ? 'File update approval' : 'Command approval'} · {approval.status}</strong>
    {approval.view.cwd && <p>Working directory: <code className="break-all">{approval.view.cwd}</code></p>}
    {approval.view.reason && <p className="whitespace-pre-wrap break-words">{approval.view.reason}</p>}
    {approval.view.command && <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950 p-2">{approval.view.command}</pre>}
    {approval.view.changes?.map(change => <div key={change.path}><p className="break-all">{change.operation}: <code>{change.path}</code></p><pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-zinc-950 p-2">{change.diff}</pre></div>)}
    {approval.view.network && <p className="break-all">Network: {approval.view.network.protocol} · {approval.view.network.host}</p>}
    {!canApprove && <p>Approval is unavailable because the full context is missing.</p>}
    <div className="flex flex-wrap gap-2">{approval.view.available.filter(choice => !['accept', 'acceptForSession'].includes(choice) || canApprove).map(choice => <button key={choice} disabled={busy || approval.status !== 'pending'} className="rounded bg-zinc-700 px-3 py-1 disabled:opacity-40" onClick={() => onDecide(choice, approval.contextHash)}>{choice === 'acceptForSession' && approval.view.kind === 'file' ? 'Allow these files for this session' : ({ accept: 'Allow once', acceptForSession: 'Allow for session', decline: 'Deny', cancel: 'Cancel' } as Record<string, string>)[choice]}</button>)}</div>
  </div>;
}
