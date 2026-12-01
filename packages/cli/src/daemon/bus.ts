import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  reduceSession,
  type AgentEvent,
  type ApprovalRequest,
  type Decision,
  type ServerMessage,
  type Session,
  type TokenDataset,
} from '@agentdeck/shared';

type Listener = (msg: ServerMessage) => void;

interface PendingApproval {
  req: ApprovalRequest;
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
  private approvals = new Map<string, PendingApproval>();
  private datasets = new Map<string, TokenDataset>();
  private listeners = new Set<Listener>();
  private logFile?: string;

  constructor(opts: BusOptions) {
    this.mode = opts.mode;
    if (opts.persist) {
      const dir = join(homedir(), '.agentdeck');
      mkdirSync(dir, { recursive: true });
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
      sessions: [...this.sessions.values()],
      approvals: [...this.approvals.values()].map((p) => p.req),
    };
  }

  listDatasets(): TokenDataset[] {
    return [...this.datasets.values()];
  }

  addDataset(ds: TokenDataset) {
    this.datasets.set(ds.id, ds);
    this.broadcast({ type: 'token_dataset', dataset: ds });
  }

  ingest(ev: AgentEvent): Session {
    if (ev.type === 'session_end') {
      for (const [id, pending] of this.approvals) {
        if (pending.req.sessionId === ev.sessionId) this.decide({ approvalId: id, action: 'reject', by: 'session_end' });
      }
    }
    const next = reduceSession(this.sessions.get(ev.sessionId), ev);
    this.sessions.set(ev.sessionId, next);
    if (this.logFile) {
      try {
        appendFileSync(this.logFile, JSON.stringify(ev) + '\n');
      } catch {
        /* logging must never break the pipeline */
      }
    }
    this.broadcast({ type: 'session_update', session: next });
    return next;
  }

  /** Registers an approval and resolves when someone (web / telegram / timeout) decides. */
  requestApproval(
    req: Omit<ApprovalRequest, 'createdAt' | 'expiresAt'> & { timeoutSec?: number },
    tool?: AgentEvent['tool'],
  ): Promise<Decision> {
    const now = Date.now();
    const timeoutMs = (req.timeoutSec ?? 300) * 1000;
    const full: ApprovalRequest = {
      id: req.id,
      sessionId: req.sessionId,
      risk: req.risk,
      ruleId: req.ruleId,
      summary: req.summary,
      detail: req.detail,
      createdAt: now,
      expiresAt: now + timeoutMs,
    };
    const session = this.sessions.get(req.sessionId);
    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(
        () => this.decide({ approvalId: full.id, action: 'reject', by: 'timeout' }),
        timeoutMs,
      );
      this.approvals.set(full.id, { req: full, resolve, timer });
      this.ingest({
        sessionId: req.sessionId,
        kind: session?.kind ?? 'claude-code',
        ts: now,
        type: 'approval_request',
        approvalId: full.id,
        tool,
      });
      this.broadcast({ type: 'approval_created', approval: full });
    });
  }

  /** Returns false if the approval does not exist (already handled / expired). */
  decide(d: Decision): boolean {
    const p = this.approvals.get(d.approvalId);
    if (!p) return false;
    this.approvals.delete(d.approvalId);
    clearTimeout(p.timer);
    const session = this.sessions.get(p.req.sessionId);
    const resolvedAt = Date.now();
    this.ingest({
      sessionId: p.req.sessionId,
      kind: session?.kind ?? 'claude-code',
      ts: resolvedAt,
      type: 'approval_resolved',
      approvalId: d.approvalId,
      text: describeDecision(d),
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
    this.broadcast(this.snapshot());
  }
}

export function describeDecision(d: Decision): string {
  const via = d.by === 'telegram' ? ' via Telegram' : d.by === 'web' ? ' via Web' : '';
  switch (d.action) {
    case 'approve':
      return `✅ Approved${via}`;
    case 'reject':
      return d.by === 'timeout' ? '⏱ Timed out → native prompt' : `⛔ Rejected${via}`;
    case 'reply':
      return `💬 ${d.text ?? ''}`.trim();
  }
}
