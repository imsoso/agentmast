import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ManagedQuestions, type ManagedInput } from './ManagedQuestions';
import { ManagedApprovalCard, type ManagedApproval } from './ManagedApproval';

type Message = { role: 'user' | 'assistant'; text: string };
type Thread = { id: string; cwd: string; status: 'open' | 'running' | 'disconnected'; result?: string; notice?: string; messages: Message[] };

type Snapshot = { threads: Thread[]; approvals: ManagedApproval[]; inputs: ManagedInput[] };

export function ManagedCodex({ token, onConnectionChange, cards }: { token: string; onConnectionChange: (connected: boolean) => void; cards: Record<string, string> }) {
  const [connected, setConnected] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>({ threads: [], approvals: [], inputs: [] });
  const [cwd, setCwd] = useState('');
  const [threadId, setThreadId] = useState('');
  const [confirmedThread, setConfirmedThread] = useState('');
  const [recent, setRecent] = useState<Array<{ id: string; cwd: string; title: string }>>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [resumeConfirmed, setResumeConfirmed] = useState<Record<string, boolean>>({});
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
  }, [cardMapping]);

  useEffect(() => {
    if (!token) return;
    let disposed = false;
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${location.host}/managed/ws`);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'authenticate', token, supportsApprovals: true, supportsInput: true }));
    ws.onmessage = event => {
      try {
        const message = JSON.parse(event.data);
        if (!disposed && message.type === 'snapshot' && Array.isArray(message.threads) && Array.isArray(message.approvals)) {
          setSnapshot({ threads: message.threads, approvals: message.approvals, inputs: Array.isArray(message.inputs) ? message.inputs : [] });
          setConnected(true);
          onConnectionChange(true);
          setError('');
        }
      } catch { if (!disposed) setError('Invalid response from daemon.'); }
    };
    ws.onclose = () => { if (!disposed) { setConnected(false); onConnectionChange(false); setSnapshot({ threads: [], approvals: [], inputs: [] }); setError('Connection closed. Check the operator credential and reconnect.'); } };
    return () => { disposed = true; ws.close(); };
  }, [token, onConnectionChange]);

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
  return <section aria-label="Managed Codex sessions" className="mt-4 space-y-4">
    {connected ? <div className="space-y-4 text-sm">

      <div className="flex gap-2"><input aria-label="Working directory" value={cwd} onChange={event => setCwd(event.target.value)} placeholder="Absolute working directory" className="min-w-0 flex-1 rounded bg-zinc-900 p-2" />
        <button disabled={busy || !cwd} className="rounded bg-zinc-700 px-3 disabled:opacity-40" onClick={() => void run(async () => { await post('/api/managed/threads', { cwd }); setCwd(''); })}>New</button></div>
      <button disabled={busy} className="rounded bg-zinc-700 px-3 py-1 disabled:opacity-40" onClick={() => void run(async () => {
        const response = await fetch('/api/managed/recent', { method: 'POST', headers: { 'content-type': 'application/json', 'x-agentmast-operator-token': token }, body: '{}' });
        if (!response.ok) throw new Error('Could not list recent sessions.');
        const data = await response.json();
        setRecent(data.threads);
      })}>Find recent sessions</button>
      {recent.length > 0 && <select aria-label="Recent sessions" value={threadId} onChange={event => { setThreadId(event.target.value); setConfirmedThread(''); }} className="w-full rounded bg-zinc-900 p-2">
        <option value="">Select a session</option>
        {recent.map(thread => <option key={thread.id} value={thread.id}>{thread.title || thread.id} · {thread.cwd}</option>)}
      </select>}
      <div className="flex gap-2"><input aria-label="Existing thread ID" value={threadId} onChange={event => { setThreadId(event.target.value); setConfirmedThread(''); }} placeholder="Existing thread ID" className="min-w-0 flex-1 rounded bg-zinc-900 p-2" />
        <button disabled={busy || !threadId.trim() || confirmedThread !== threadId.trim()} className="rounded bg-zinc-700 px-3 disabled:opacity-40" onClick={() => void run(async () => { await post('/api/managed/resume', { threadId: threadId.trim(), otherClientsStopped: true }); setThreadId(''); setConfirmedThread(''); })}>Resume</button></div>
      <p className="text-xs text-zinc-400">Before resuming, stop using that thread in all other Codex clients. AgentMast cannot verify whether another client is using it; active turns cannot be attached safely.</p>
      <label className="flex items-start gap-2 text-xs text-zinc-300"><input type="checkbox" disabled={!threadId.trim()} checked={!!threadId.trim() && confirmedThread === threadId.trim()} onChange={event => setConfirmedThread(event.target.checked ? threadId.trim() : '')} />I have stopped using this thread in all other Codex clients.</label>
      <p className="text-xs text-zinc-400">Command approvals, supported file changes, permission requests and blocking questions are available. Other requests interrupt the turn.</p>
      {snapshot.threads.map(thread => {
        const target = targets[thread.id];
        const content = <div key={thread.id} className="mt-4 space-y-2 rounded border border-zinc-700 p-3">
        <p className="break-all font-mono text-xs text-zinc-400">{thread.cwd} · {thread.id} · {thread.status}{thread.result ? ` · ${thread.result}` : ''}</p>
        {thread.notice && <p className="text-amber-300">{thread.notice}</p>}
        <div className="max-h-80 space-y-2 overflow-auto">{thread.messages.map((message, index) => <div key={index}><strong>{message.role === 'user' ? 'You' : 'Codex'}</strong><pre className="whitespace-pre-wrap break-words font-sans">{message.text}</pre></div>)}</div>
        {snapshot.approvals.filter(approval => approval.threadId === thread.id).map(approval => <ManagedApprovalCard key={approval.id} approval={approval} busy={busy}
          onDecide={(decision, contextHash, selection, scope) => void run(() => post(`/api/managed/threads/${thread.id}/approvals/${approval.id}`, { decision, ...(contextHash ? { contextHash } : {}), ...(selection ? { selection } : {}), ...(scope ? { scope } : {}) }))} />)}
        {snapshot.inputs.filter(input => input.threadId === thread.id).map(input => <ManagedQuestions key={input.id} request={input} busy={busy} onAnswer={async answers => {
          setBusy(true);
          try { await post(`/api/managed/threads/${thread.id}/questions/${input.id}`, { answers }); }
          catch (err) { setError(err instanceof Error ? err.message : 'Request failed.'); throw err; }
          finally { setBusy(false); }
        }} />)}
        {thread.status === 'running' && <button disabled={busy} className="rounded bg-zinc-700 px-3 py-1 disabled:opacity-40" onClick={() => void run(() => post(`/api/managed/threads/${thread.id}/interrupt`, {}))}>Stop</button>}
        {thread.status === 'disconnected' && <div className="space-y-2 text-xs text-zinc-300">
          <p>Stop using this thread in all other Codex clients before resuming. AgentMast cannot verify other clients.</p>
          <label className="flex gap-2"><input type="checkbox" checked={!!resumeConfirmed[thread.id]} onChange={event => { const checked = event.target.checked; setResumeConfirmed(previous => ({ ...previous, [thread.id]: checked })); }} />I have stopped using this thread in all other Codex clients.</label>
          <button type="button" className="deck-button" disabled={busy || !resumeConfirmed[thread.id]} onClick={() => void run(async () => { await post('/api/managed/resume', { threadId: thread.id, otherClientsStopped: true }); setResumeConfirmed(previous => ({ ...previous, [thread.id]: false })); })}>Resume</button>
        </div>}
        <div className="flex gap-2"><textarea aria-label={`Message for ${thread.id}`} value={drafts[thread.id] ?? ''} onChange={event => setDrafts(previous => ({ ...previous, [thread.id]: event.target.value }))} className="min-w-0 flex-1 rounded bg-zinc-900 p-2" rows={2} />
          <button disabled={busy || thread.status !== 'open' || !drafts[thread.id]?.trim()} className="rounded bg-emerald-800 px-3 disabled:opacity-40" onClick={() => void run(async () => { await post(`/api/managed/threads/${thread.id}/messages`, { text: drafts[thread.id] }); setDrafts(previous => ({ ...previous, [thread.id]: '' })); })}>Send</button></div>
        </div>;
        return target ? createPortal(content, target, thread.id) : content;
      })}
    </div> : error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
  </section>;
}
