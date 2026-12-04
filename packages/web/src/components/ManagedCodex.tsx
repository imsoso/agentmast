import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ManagedQuestions, type ManagedInput } from './ManagedQuestions';
import type { ManagedApproval } from './ManagedApproval';
import { ApprovalList } from './ApprovalList';
import { connectManaged } from '../managed-connection';

type Thread = { id: string; cwd: string; status: 'open' | 'running' | 'disconnected'; native?: boolean; result?: string; notice?: string };
type Snapshot = { threads: Thread[]; approvals: ManagedApproval[]; inputs: ManagedInput[] };

export function ManagedCodex({ token, cards, layoutKey }: { token: string; cards: Record<string, string>; layoutKey: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot>({ threads: [], approvals: [], inputs: [] });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [targets, setTargets] = useState<Record<string, HTMLElement>>({});
  const cardMapping = JSON.stringify(cards);

  useLayoutEffect(() => {
    const mapping = JSON.parse(cardMapping) as Record<string, string>;
    const next: Record<string, HTMLElement> = {};
    for (const [threadId, cardId] of Object.entries(mapping)) {
      const target = document.getElementById(`managed-content-${cardId}`);
      if (target) next[threadId] = target;
    }
    setTargets(next);
  }, [cardMapping, layoutKey]);

  useEffect(() => {
    if (!token) return;
    return connectManaged(token, {
      snapshot: value => { setSnapshot(value as Snapshot); setError(''); },
      disconnected: () => { setSnapshot({ threads: [], approvals: [], inputs: [] }); setError('Connection closed. Reopen the dashboard with agentmast open if it remains unavailable.'); },
      invalid: () => setError('Invalid response from daemon.'),
    });
  }, [token]);

  async function post(path: string, body: unknown) {
    setError('');
    const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-agentmast-operator-token': token }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Request failed.');
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    try { await action(); } catch (err) { setError(err instanceof Error ? err.message : 'Request failed.'); }
    finally { setBusy(false); }
  }

  if (!token) return null;
  return <section aria-label="Codex approvals" className="mt-4 space-y-4">
    {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
    {snapshot.threads.map(thread => {
      const target = targets[thread.id];
      const approvals = snapshot.approvals.filter(approval => approval.threadId === thread.id);
      const inputs = snapshot.inputs.filter(input => input.threadId === thread.id);
      if (!approvals.length && !inputs.length) return null;
      const content = <div key={thread.id} className="space-y-2">
        <ApprovalList approvals={[]} connected={true} onDecide={() => {}} managedApprovals={approvals} managedBusy={busy}
          onManagedDecide={(id, decision, contextHash, selection, scope) => void run(() => post(`/api/managed/threads/${thread.id}/approvals/${id}`, { decision, ...(contextHash ? { contextHash } : {}), ...(selection ? { selection } : {}), ...(scope ? { scope } : {}) }))} />
        {inputs.map(input => <ManagedQuestions key={input.id} request={input} busy={busy} onAnswer={async answers => {
          setBusy(true);
          try { await post(`/api/managed/threads/${thread.id}/questions/${input.id}`, { answers }); }
          catch (err) { setError(err instanceof Error ? err.message : 'Request failed.'); throw err; }
          finally { setBusy(false); }
        }} />)}
      </div>;
      return target ? createPortal(content, target, thread.id) : content;
    })}
  </section>;
}
