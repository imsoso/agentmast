import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir } from '../local-state.js';
import { DEFAULT_APPROVAL_TIMEOUT_SEC } from '../approval-limits.js';
import {
  reduceSession,
  type AgentEvent,
  type ApprovalRequest,
  type Decision,
  type ServerMessage,
  type Session,
  type TokenDataset,
} from '@agentdeck/shared';

const MAX_EVENT_LOG_BYTES = 2 * 1024 * 1024;

type Listener = (msg: ServerMessage) => void;

interface PendingApproval {
  req: ApprovalRequest;
  turnId?: string;
  resolve: (d: Decision) => void;
  timer: NodeJS.Timeout;
}

export interface BusOptions {
  mode: 'live' | 'demo';
  /** append normalized events to ~/.agentdeck/events.jsonl */
  persist?: boolean;
}

/** In-memory source of truth: sessions, pending approvals, token datasets. */
export class Bus {
  readonly mode: 'live' | 'demo';
  private sessions = new Map<string, Session>();
  private managedSessions = new Map<string, Session>();
  private approvals = new Map<string, PendingApproval>();
  private interruptedTurns = new Map<string, string>();
  private inputCalls = new Map<string, Set<string>>();
  private datasets = new Map<string, TokenDataset>();
  private listeners = new Set<Listener>();
  private logFile?: string;

  constructor(opts: BusOptions) {
    this.mode = opts.mode;
    if (opts.persist) {
      const dir = stateDir();
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      this.logFile = join(dir, 'events.jsonl');
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  broadcast(msg: ServerMessage) {
    for (const fn of this.listeners) fn(msg);
  }

  snapshot(): Extract<ServerMessage, { type: 'snapshot' }> {
    return {
      type: 'snapshot',
      mode: this.mode,
      sessions: [...this.sessions.values(), ...this.managedSessions.values()],
      approvals: [...this.approvals.values()].map((p) => p.req),
    };
  }

  /** Publish bridge-owned cards without interpreting their protocol or decisions. */
  setManagedSessions(sessions: Session[]): void {
    const next = new Map(sessions.map(session => [session.id, session]));
    const removed = [...this.managedSessions.keys()].filter(id => !next.has(id));
    this.managedSessions = next;
    for (const id of removed) this.broadcast({ type: 'session_removed', sessionId: id });
    for (const session of next.values()) this.broadcast({ type: 'session_update', session });
  }

  listDatasets(): TokenDataset[] {
    return [...this.datasets.values()];
  }

  /** Remove a Hook observation after its Codex identity is confirmed as managed. */
  removeCodexObservation(id: string): void {
    if (this.sessions.get(id)?.kind !== 'codex') return;
    for (const [approvalId, pending] of this.approvals) {
      if (pending.req.sessionId === id) this.decide({ approvalId, action: 'defer', by: 'unavailable' });
    }
    this.sessions.delete(id);
    this.inputCalls.delete(id);
    this.interruptedTurns.delete(id);
    this.broadcast({ type: 'session_removed', sessionId: id });
  }

  addDataset(ds: TokenDataset) {
    this.datasets.set(ds.id, ds);
    this.broadcast({ type: 'token_dataset', dataset: ds });
  }

  ingest(ev: AgentEvent): Session {
    if (ev.type === 'interrupt' && ev.turnId) this.interruptedTurns.set(ev.sessionId, ev.turnId);
    if (ev.type === 'session_end' || ev.type === 'interrupt') {
      for (const [id, pending] of this.approvals) {
        if (pending.req.sessionId !== ev.sessionId) continue;
        if (ev.type === 'session_end' || !ev.turnId || !pending.turnId || ev.turnId === pending.turnId) {
          this.decide({ approvalId: id, action: 'reject', by: ev.type === 'session_end' ? 'session_end' : 'cancelled' });
        }
      }
    }
    let inputCount: number | undefined;
    if (ev.kind !== 'codex') {
      if (ev.type === 'session_start' || ev.type === 'session_end' || ev.type === 'stop' || ev.type === 'interrupt') {
        if (this.inputCalls.delete(ev.sessionId)) inputCount = 0;
      } else if (ev.inputCallId && (ev.type === 'tool_pre' || ev.type === 'tool_post')) {
        const calls = this.inputCalls.get(ev.sessionId) ?? new Set<string>();
        if (ev.type === 'tool_pre') calls.add(ev.inputCallId);
        else calls.delete(ev.inputCallId);
        if (calls.size) this.inputCalls.set(ev.sessionId, calls);
        else this.inputCalls.delete(ev.sessionId);
        inputCount = calls.size;
      }
    }
    let next = reduceSession(this.sessions.get(ev.sessionId), ev);
    if (inputCount !== undefined && ev.type !== 'session_end') {
      next = reduceSession(next, { sessionId: ev.sessionId, kind: ev.kind, ts: ev.ts, type: 'input_status', pendingInputCount: inputCount });
    }
    this.sessions.set(ev.sessionId, next);
    if (this.logFile && ev.type !== 'reply_preview' && ev.type !== 'input_status') {
      try {
        try {
          if (statSync(this.logFile).size >= MAX_EVENT_LOG_BYTES) renameSync(this.logFile, `${this.logFile}.1`);
        } catch {
          /* file may not exist yet */
        }
        const { replyPreview: _replyPreview, pendingInputCount: _pendingInputCount, inputCallId: _inputCallId, text: _text, tool, ...loggedEvent } = ev;
        const sanitized = tool ? { ...loggedEvent, tool: { name: tool.name } } : loggedEvent;
        appendFileSync(this.logFile, JSON.stringify(sanitized) + '\n', { mode: 0o600 });
      } catch {
        /* logging must never break the pipeline */
      }
    }
    this.broadcast({ type: 'session_update', session: next });
    return next;
  }

  /** Registers an approval and resolves when someone (web / telegram / timeout) decides. */
  requestApproval(
    req: Omit<ApprovalRequest, 'createdAt' | 'expiresAt'> & { timeoutSec?: number; title?: string; cwd?: string; turnId?: string },
    tool?: AgentEvent['tool'],
  ): Promise<Decision> {
    const now = Date.now();
    const timeoutMs = (req.timeoutSec ?? DEFAULT_APPROVAL_TIMEOUT_SEC) * 1000;
    const session = this.sessions.get(req.sessionId);
    if (req.origin) {
      const interrupted = req.turnId && this.interruptedTurns.get(req.sessionId) === req.turnId;
      if (session?.status === 'done' || interrupted) {
        return Promise.resolve({ approvalId: req.id, action: 'reject', by: interrupted ? 'cancelled' : 'session_end' });
      }
    }
    const full: ApprovalRequest = {
      id: req.id,
      sessionId: req.sessionId,
      risk: req.risk,
      ruleId: req.ruleId,
      origin: req.origin,
      permissionSuggestions: req.permissionSuggestions,
      summary: req.summary,
      detail: req.detail,
      createdAt: now,
      expiresAt: now + timeoutMs,
    };
    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(
        () => this.decide({ approvalId: full.id, action: 'reject', by: 'timeout' }),
        timeoutMs,
      );
      this.approvals.set(full.id, { req: full, turnId: req.turnId, resolve, timer });
      this.ingest({
        sessionId: req.sessionId,
        kind: req.origin ?? session?.kind ?? 'claude-code',
        ts: now,
        type: 'approval_request',
        approvalId: full.id,
        title: req.title,
        cwd: req.cwd,
        tool,
      });
      this.broadcast({ type: 'approval_created', approval: full });
    });
  }

  /** Returns false if the approval does not exist (already handled / expired). */
  decide(d: Decision): boolean {
    const p = this.approvals.get(d.approvalId);
    if (!p || (d.action === 'defer' && (!p.req.origin || (d.by !== 'web' && d.by !== 'telegram' && d.by !== 'unavailable')))) return false;
    if (p.req.origin === 'antigravity' && d.action === 'reply') return false;
    if (d.suggestionId !== undefined && (d.action !== 'approve' || (d.by !== 'web' && d.by !== 'telegram') || !p.req.permissionSuggestions?.some(suggestion => suggestion.id === d.suggestionId))) return false;
    const resolvedAt = Date.now();
    if ((d.by === 'web' || d.by === 'telegram' || d.by === 'replay') && resolvedAt >= p.req.expiresAt) {
      this.decide({ approvalId: d.approvalId, action: 'reject', by: 'timeout' });
      return false;
    }
    this.approvals.delete(d.approvalId);
    clearTimeout(p.timer);
    const session = this.sessions.get(p.req.sessionId);
    this.ingest({
      sessionId: p.req.sessionId,
      kind: session?.kind ?? 'claude-code',
      ts: resolvedAt,
      type: 'approval_resolved',
      approvalId: d.approvalId,
      approvalFallback: !!p.req.origin && (d.by === 'timeout' || d.action === 'defer'),
      text: describeDecision(d, p.req.origin),
    });
    this.broadcast({ type: 'approval_resolved', decision: { ...d, resolvedAt } });
    p.resolve(d);
    return true;
  }

  getApproval(id: string): ApprovalRequest | undefined {
    return this.approvals.get(id)?.req;
  }

  /** Clears everything (used when a demo scenario loops). */
  reset() {
    for (const id of [...this.approvals.keys()]) this.decide({ approvalId: id, action: 'reject', by: 'session_end' });
    this.sessions.clear();
    this.managedSessions.clear();
    this.interruptedTurns.clear();
    this.inputCalls.clear();
    this.broadcast(this.snapshot());
  }
}

export function describeDecision(d: Decision, origin?: ApprovalRequest['origin']): string {
  if (d.by === 'cancelled') return 'Approval cancelled';
  const via = d.by === 'telegram' ? ' via Telegram' : d.by === 'web' ? ' via Web' : '';
  switch (d.action) {
    case 'approve':
      return `✅ Approved${via}`;
    case 'reject':
      return d.by === 'timeout' ? '⏱ Timed out → native prompt' : `⛔ Rejected${via}`;
    case 'reply':
      return `💬 ${d.text ?? ''}`.trim();
    case 'defer':
      return origin === 'zcode' ? 'Continue in ZCode' : origin === 'claude-code' ? 'Continue in Claude Code' : 'Continue in Codex';
  }
}
