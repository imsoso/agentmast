import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_APPROVAL_REPLY_LENGTH, type AgentEvent, type ApprovalRequest, type ClientMessage, type Decision, type Session } from '@agentdeck/shared';
import { DEFAULT_APPROVAL_TIMEOUT_SEC, MAX_APPROVAL_TIMEOUT_SEC } from '../approval-limits.js';
import { TranscriptUsage } from '../tokens/transcripts.js';
import { ApprovalRouting } from './approval-routing.js';
import type { Bus } from './bus.js';
import { ZCodeApprovals, type HookApproval } from './zcode-approvals.js';
import { InputRequests, parseQuestions } from './input-requests.js';
import { OperatorBootstrap } from '../codex/operator-bootstrap.js';
import type { OperatorCredentials } from '../codex/operator-credentials.js';
import type { SharedSessions } from '../codex/shared-sessions.js';
import type { ProxyTelegramSessions } from '../codex/proxy-telegram-sessions.js';
import { permissionSuggestions } from '../adapters/permission-suggestions.js';

export interface ServerOptions {
  bus: Bus;
  port: number;
  token?: string;
  operatorCredentials?: OperatorCredentials;
  sharedSessions?: SharedSessions;
  proxySessions?: ProxyTelegramSessions;
  openCodexBridge?: () => Promise<{ url: string; token: string }>;
  approvalTimeoutSec?: number;
  host?: string;
  /** directory with the built web UI (index.html) */
  webDir?: string;
  onClientMessage?: (msg: ClientMessage, ws: WebSocket) => void;
  onFirstWebClient?: () => void;
}

const ALLOWED_EVENT_TYPES = new Set<AgentEvent['type']>([
  'session_start', 'prompt', 'tool_pre', 'tool_post', 'notify', 'stop', 'interrupt', 'session_end',
  'usage', 'reply_preview', 'input_status', 'approval_request', 'approval_resolved',
]);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

/**
 * Browsers may hit 127.0.0.1 from any website. Only accept browser requests whose
 * Origin is local; non-browser clients (hooks, curl) send no Origin header.
 */
function isAllowedOrigin(origin: string | undefined, port: number): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.port === String(port) && url.origin === origin;
  } catch { return false; }
}

function isAllowedHost(host: string | undefined, port: number): boolean {
  return [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(host ?? '');
}

function validToken(value: string | string[] | undefined, expected?: string): boolean {
  if (typeof value !== 'string' || !expected) return false;
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body?: unknown) {
  if (res.writableEnded || res.destroyed) return;
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readJson<T>(req: IncomingMessage, limit = 1_000_000): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error('payload too large');
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as T;
}

function readDecision(approvalId: unknown, value: unknown): Pick<Decision, 'approvalId' | 'action' | 'text' | 'suggestionId'> | undefined {
  if (typeof approvalId !== 'string' || !approvalId || !value || typeof value !== 'object') return;
  const { action, text, suggestionId } = value as Record<string, unknown>;
  if (suggestionId !== undefined) {
    if (action !== 'approve' || typeof suggestionId !== 'string' || !/^[a-f0-9]{64}$/.test(suggestionId)) return;
    return { approvalId, action, suggestionId };
  }
  if (action === 'approve' || action === 'reject' || action === 'defer') return { approvalId, action };
  if (action === 'reply' && typeof text === 'string' && text.length <= MAX_APPROVAL_REPLY_LENGTH && text.trim()) {
    return { approvalId, action, text: text.trim() };
  }
}

export function startServer(opts: ServerOptions) {
  const { bus } = opts;
  const bootstrap = opts.operatorCredentials ? new OperatorBootstrap(opts.operatorCredentials) : undefined;
  const routing = new ApprovalRouting(bus);
  const inputs = new InputRequests(bus);
  const managedTimes = new Map<string, number>();
  const managedCardIds = new Map<string, string>();
  const managedSnapshot = () => {
    const legacy = typeof opts.sharedSessions?.snapshot === 'function' ? opts.sharedSessions.snapshot() : { threads: [], approvals: [], inputs: [] };
    const proxy = opts.proxySessions?.snapshot() ?? { threads: [], approvals: [], inputs: [] };
    const duplicateThreads = new Set(proxy.threads.filter(thread => legacy.threads.some(other => other.id === thread.id)).map(thread => thread.id));
    const duplicateApprovals = new Set(proxy.approvals.filter(approval => legacy.approvals.some(other => other.id === approval.id)).map(approval => approval.id));
    return {
      threads: [...legacy.threads, ...proxy.threads].filter(thread => !duplicateThreads.has(thread.id)),
      approvals: [...legacy.approvals, ...proxy.approvals].filter(approval => !duplicateThreads.has(approval.threadId) && !duplicateApprovals.has(approval.id)),
      inputs: (legacy.inputs ?? []).filter(input => !duplicateThreads.has(input.threadId)),
    };
  };
  const managedWireSnapshot = () => opts.sharedSessions || opts.proxySessions ? managedSnapshot() : { threads: [], approvals: [] };
  const subscribeManaged = (listener: () => void) => {
    const unsubscribers = [opts.sharedSessions?.subscribe(listener), opts.proxySessions?.subscribe(listener)];
    return () => unsubscribers.forEach(unsubscribe => unsubscribe?.());
  };
  const suppressCodexHook = (id: string) => !!opts.sharedSessions?.suppressCodexHook(id) || !!opts.proxySessions?.suppressCodexHook(id);
  const managedCards = (authorized: boolean): Session[] => {
    const snapshot = managedSnapshot();
    return snapshot.threads.map(thread => {
      if (!managedTimes.has(thread.id)) managedTimes.set(thread.id, Date.now());
      if (!managedCardIds.has(thread.id)) managedCardIds.set(thread.id, randomUUID());
      const startedAt = managedTimes.get(thread.id)!;
      const waitingApproval = snapshot.approvals.some(approval => approval.threadId === thread.id);
      const waitingInput = snapshot.inputs?.some(input => input.threadId === thread.id);
      return { id: managedCardIds.get(thread.id)!, managed: true, ...(authorized ? { managedThreadId: thread.id } : {}), kind: 'codex', title: authorized ? thread.cwd.split('/').filter(Boolean).at(-1) || 'Codex' : 'Managed Codex', cwd: authorized ? thread.cwd : '',
        status: waitingApproval ? 'waiting_approval' : waitingInput ? 'waiting_input' : thread.status === 'running' ? 'running' : thread.status === 'disconnected' ? 'done' : 'idle',
        startedAt, lastEventAt: Date.now(), pendingApprovalIds: [], tokens: authorized ? thread.tokens ?? {} : {}, ...(waitingInput ? { pendingInputCount: 1 } : {}) };
    });
  };
  const redactSession = (session: Session): Session => ({ ...session, title: session.managed ? 'Managed Codex' : 'Agent session', cwd: '', tokens: {}, pendingApprovalIds: [], managedThreadId: undefined, lastAction: undefined, lastReply: undefined });
  const deckSnapshot = (authorized: boolean) => {
    const snapshot = bus.snapshot();
    const visible = authorized || bus.mode === 'demo';
    return { ...snapshot, sessions: snapshot.sessions.map(session => visible ? session : redactSession(session)), approvals: visible ? snapshot.approvals : [] };
  };
  const unsubscribeInputLifecycle = bus.subscribe(msg => {
    if (msg.type === 'session_update' && ['done', 'turn_done', 'waiting_input'].includes(msg.session.status)) inputs.cancelSession(msg.session.id);
  });
  const unsubscribeManagedObservations = subscribeManaged(() => {
    for (const session of bus.snapshot().sessions) {
      if (!session.managed && session.kind === 'codex' && suppressCodexHook(session.id)) bus.removeCodexObservation(session.id);
    }
    bus.setManagedSessions(managedCards(true));
  });
  bus.setManagedSessions(managedCards(true));
  let inputDisconnectTimer: NodeJS.Timeout | undefined;
  const inputHooks = new Map<string, { id: string; fingerprint: string; result: Promise<string[] | undefined>; waiters: number }>();
  const completedInputHooks = new Map<string, number>();
  const transcripts = bus.mode === 'live' ? new TranscriptUsage(event => {
    if (event.kind === 'codex' && suppressCodexHook(event.sessionId)) return;
    bus.ingest(event);
  }) : undefined;
  const zcodeApprovals = bus.mode === 'live' ? new ZCodeApprovals() : undefined;
  const approvalTimeoutSec = opts.approvalTimeoutSec ?? DEFAULT_APPROVAL_TIMEOUT_SEC;
  if (!Number.isFinite(approvalTimeoutSec) || approvalTimeoutSec <= 0 || approvalTimeoutSec > MAX_APPROVAL_TIMEOUT_SEC) {
    throw new Error(`Approval timeout must be greater than 0 and at most ${MAX_APPROVAL_TIMEOUT_SEC} seconds`);
  }
  const host = opts.host ?? '127.0.0.1';
  const webClients = new Map<WebSocket, boolean>();
  const authorizedWebClients = new Set<WebSocket>();
  const inputClients = new Set<WebSocket>();
  let sawFirstClient = false;

  const server = createServer(async (req, res) => {
    try {
      const port = (server.address() as import('node:net').AddressInfo).port;
      if (!isAllowedHost(req.headers.host, port)) return send(res, 421, { error: 'host not allowed' });
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      const path = url.pathname;

    if (path.startsWith('/api/')) {
      const tokenAuth = validToken(req.headers['x-agentdeck-token'], opts.token);
      const originAuth = isAllowedOrigin(req.headers.origin, port);
      if (req.headers.origin && !originAuth) return send(res, 403, { error: 'origin not allowed' });
      if (path === '/api/codex/bridge') {
        res.setHeader('cache-control', 'no-store');
        if (req.method !== 'POST' || !opts.openCodexBridge) return send(res, 404, { error: 'not found' });
        if (!tokenAuth || req.headers.origin) return send(res, 403, { error: 'authentication required' });
        try { return send(res, 200, await opts.openCodexBridge()); }
        catch { return send(res, 503, { error: 'Codex bridge unavailable' }); }
      }
      if (path.startsWith('/api/operator/bootstrap/')) {
        res.setHeader('cache-control', 'no-store');
        if (!bootstrap || req.method !== 'POST') return send(res, 404, { error: 'not found' });
        if (path === '/api/operator/bootstrap/issue') {
          if (!tokenAuth || req.headers.origin) return send(res, 403, { error: 'authentication required' });
          try { return send(res, 200, { ticket: bootstrap.issue() }); }
          catch { return send(res, 429, { error: 'too many dashboard launches' }); }
        }
        if (path === '/api/operator/bootstrap/claim') {
          if (!originAuth) return send(res, 403, { error: 'authentication required' });
          if (!(req.headers['content-type'] ?? '').includes('application/json')) return send(res, 415, { error: 'content-type must be application/json' });
          try {
            const value = await readJson<unknown>(req, 1024);
            if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1) return send(res, 400, { error: 'invalid request' });
            const credential = bootstrap.claim((value as Record<string, unknown>).ticket);
            return credential ? send(res, 200, { token: credential }) : send(res, 410, { error: 'ticket expired' });
          } catch { return send(res, 400, { error: 'bootstrap failed' }); }
        }
        return send(res, 404, { error: 'not found' });
      }
      if (path === '/api/managed' || path.startsWith('/api/managed/')) {
        res.setHeader('cache-control', 'no-store');
        if (!opts.operatorCredentials?.verify(req.headers['x-agentmast-operator-token'])) return send(res, 403, { error: 'authentication required' });
        if (req.method === 'GET' && path === '/api/managed/state') {
          if (!opts.sharedSessions && !opts.proxySessions) return send(res, 200, { threads: [], approvals: [] });
          const snapshot = managedSnapshot();
          // Secret questions are available only to the authenticated local web channel.
          if (!originAuth) snapshot.inputs = snapshot.inputs.filter(input => input.questions.every(question => !question.isSecret));
          return send(res, 200, snapshot);
        }
        const interruptRoute = path.match(/^\/api\/managed\/threads\/([\w-]+)\/interrupt$/);
        if (req.method === 'POST' && interruptRoute && opts.sharedSessions) {
          if (!originAuth) return send(res, 403, { error: 'origin required' });
          if (!(req.headers['content-type'] ?? '').includes('application/json')) return send(res, 415, { error: 'content-type must be application/json' });
          try {
            const value = await readJson<unknown>(req, 1024);
            if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length) return send(res, 400, { error: 'invalid request' });
            await opts.sharedSessions.stop(interruptRoute[1]);
            return send(res, 202, { ok: true });
          } catch { return send(res, 400, { error: 'could not interrupt turn' }); }
        }
        const inputRoute = path.match(/^\/api\/managed\/threads\/([\w-]+)\/questions\/([\w-]+)$/);
        if (req.method === 'POST' && inputRoute && opts.sharedSessions) {
          if (!originAuth) return send(res, 403, { error: 'origin required' });
          if (!(req.headers['content-type'] ?? '').includes('application/json')) return send(res, 415, { error: 'content-type must be application/json' });
          try {
            const value = await readJson<unknown>(req, 65_536);
            if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'answers')) return send(res, 400, { error: 'invalid request' });
            const result = opts.sharedSessions.answer(inputRoute[1], inputRoute[2], (value as { answers: unknown }).answers);
            return send(res, result === 'submitted' ? 202 : 409, { result });
          } catch { return send(res, 400, { error: 'request could not be completed' }); }
        }
        const decisionRoute = path.match(/^\/api\/managed\/threads\/([\w-]+)\/approvals\/([\w-]+)$/);
        if (req.method === 'POST' && decisionRoute && opts.sharedSessions) {
          if (!originAuth) return send(res, 403, { error: 'origin required' });
          if (!(req.headers['content-type'] ?? '').includes('application/json')) return send(res, 415, { error: 'content-type must be application/json' });
          try {
            const value = await readJson<unknown>(req, 40_000);
            if (!value || typeof value !== 'object' || Array.isArray(value)) return send(res, 400, { error: 'invalid request' });
            const data = value as Record<string, unknown>;
            if (decisionRoute && typeof data.decision === 'string' && Object.keys(data).every(key => ['decision', 'contextHash', 'selection', 'scope'].includes(key))
              && (data.contextHash === undefined || typeof data.contextHash === 'string')
              && (data.selection === undefined || Array.isArray(data.selection)) && (data.scope === undefined || typeof data.scope === 'string')) {
              const snapshot = opts.proxySessions ? managedSnapshot() : undefined;
              const proxyApproval = opts.proxySessions?.snapshot().approvals.some(approval => approval.threadId === decisionRoute[1] && approval.id === decisionRoute[2]);
              if (snapshot && !snapshot.approvals.some(approval => approval.threadId === decisionRoute[1] && approval.id === decisionRoute[2])) return send(res, 409, { result: 'not_found' });
              const result = proxyApproval
                ? opts.proxySessions!.decide(decisionRoute[1], decisionRoute[2], data.decision, data.contextHash, data.selection, data.scope)
                : opts.sharedSessions.decide(decisionRoute[1], decisionRoute[2], data.decision, data.contextHash, data.selection, data.scope);
              return send(res, result === 'submitted' ? 202 : 409, { result });
            }
          } catch { return send(res, 400, { error: 'request could not be completed' }); }
          return send(res, 400, { error: 'invalid request' });
        }
        return send(res, 404, { error: 'not found' });
      }
      if (req.method === 'POST' && (path === '/api/events' || path === '/api/approvals' || path === '/api/input-requests' ? !tokenAuth : !originAuth)) return send(res, 403, { error: 'authentication required' });
      if (req.method === 'POST' && !(req.headers['content-type'] ?? '').includes('application/json')) {
        return send(res, 415, { error: 'content-type must be application/json' });
      }
      try {
        return await handleApi(req, res, path);
      } catch {
        return send(res, 400, { error: 'invalid request' });
      }
    }
    return serveStatic(res, path);
    } catch {
      return send(res, 400, { error: 'bad request' });
    }
  });

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string) {
    if (req.method === 'GET' && path === '/api/health') return send(res, 200, { ok: true, mode: bus.mode });
    if (req.method === 'GET' && path === '/api/state') {
      res.setHeader('cache-control', 'no-store');
      return send(res, 200, deckSnapshot(!!opts.operatorCredentials?.verify(req.headers['x-agentmast-operator-token'])));
    }
    if (req.method === 'GET' && path === '/api/tokens/datasets') return send(res, 200, bus.listDatasets());

    if (req.method === 'POST' && path === '/api/events') {
      const { transcriptPath, ...ev } = await readJson<AgentEvent & { transcriptPath?: unknown }>(req);
      if (typeof ev.sessionId !== 'string' || !ev.sessionId || ev.sessionId.length > 512
        || typeof ev.type !== 'string' || !ALLOWED_EVENT_TYPES.has(ev.type)
        || (ev.kind !== undefined && (typeof ev.kind !== 'string' || !ev.kind || ev.kind.length > 64))) {
        return send(res, 400, { error: 'invalid event' });
      }
      const event = { ...ev, kind: ev.kind ?? 'generic', ts: ev.ts ?? Date.now() };
      if (event.kind === 'codex' && suppressCodexHook(event.sessionId)) return send(res, 202, { ok: true });
      // ZCode can emit SessionStart when a user opens an existing conversation without running a turn.
      if (bus.mode === 'live' && event.kind === 'zcode' && event.type === 'session_start') return send(res, 202, { ok: true });
      bus.ingest(event);
      transcripts?.track(event, transcriptPath);
      return send(res, 202, { ok: true });
    }

    if (req.method === 'POST' && path === '/api/input-requests') {
      const body = await readJson<{ sessionId?: unknown; callId?: unknown; questions?: unknown }>(req, 32_768);
      const questions = parseQuestions(body.questions);
      if (typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId.length > 512
        || typeof body.callId !== 'string' || !body.callId.trim() || body.callId.length > 512 || !questions) {
        return send(res, 400, { error: 'invalid input request' });
      }
      const session = bus.snapshot().sessions.find(item => item.id === body.sessionId);
      if (bus.mode !== 'live' || !inputs.available || res.destroyed || session?.kind !== 'claude-code'
        || ['done', 'turn_done', 'waiting_input'].includes(session.status)) return send(res, 204);
      const key = JSON.stringify([body.sessionId, body.callId]);
      const fingerprint = JSON.stringify(questions);
      const now = Date.now();
      for (const [id, expires] of completedInputHooks) if (expires <= now) completedInputHooks.delete(id);
      if (completedInputHooks.has(key)) return send(res, 204);
      let hook = inputHooks.get(key);
      if (hook && hook.fingerprint !== fingerprint) return send(res, 204);
      if (!hook) {
        const { request, result } = inputs.create(body.sessionId, questions, approvalTimeoutSec * 1000);
        hook = { id: request.id, fingerprint, result, waiters: 0 };
        inputHooks.set(key, hook);
        void result.then(() => {
          inputHooks.delete(key);
          completedInputHooks.set(key, Date.now() + 590_000);
        });
      }
      const current = hook;
      current.waiters++;
      res.once('close', () => {
        current.waiters--;
        if (!res.writableEnded && current.waiters === 0) inputs.resolve(current.id);
      });
      const answers = await current.result;
      if (!answers) return send(res, 204);
      return send(res, 200, { answers });
    }

    // Long-poll: the hook process blocks here until a decision is made.
    if (req.method === 'POST' && path === '/api/approvals') {
      const body = await readJson<Partial<Omit<ApprovalRequest, 'id' | 'createdAt' | 'expiresAt'>> & {
        title?: string;
        cwd?: string;
        turnId?: string;
        tool?: AgentEvent['tool'];
        timeoutSec?: number;
        zcodeTool?: unknown;
      }>(req);
      if (!body || typeof body.sessionId !== 'string' || !body.sessionId || typeof body.summary !== 'string' || !body.summary
        || typeof body.detail?.tool !== 'string' || !body.detail.tool) return send(res, 400, { error: 'invalid approval request' });
      const { sessionId, summary, detail, tool } = body;
      if (body.origin === 'codex' && suppressCodexHook(sessionId)) return send(res, 204);
      const title = typeof body.title === 'string' ? body.title : undefined;
      const cwd = typeof body.cwd === 'string' ? body.cwd : undefined;
      const origin = body.origin === 'codex' || body.origin === 'zcode' || body.origin === 'claude-code' || body.origin === 'antigravity' ? body.origin : undefined;
      const suggestions = (origin === 'claude-code' || origin === 'zcode') && Array.isArray(body.permissionSuggestions) && body.permissionSuggestions.length <= 8
        ? body.permissionSuggestions.flatMap(candidate => {
          try {
            if (!candidate || typeof candidate.display !== 'string') return [];
            const [parsed] = permissionSuggestions([JSON.parse(candidate.display)]);
            return parsed?.id === candidate.id && parsed.display === candidate.display ? [parsed] : [];
          } catch { return []; }
        }) : [];
      if (origin && bus.mode !== 'live') return send(res, 204);
      if (res.destroyed) return;
      const showNativePrompt = (kind: NonNullable<ApprovalRequest['origin']>) => {
        bus.ingest({ sessionId, kind, ts: Date.now(), type: 'notify', notifyKind: 'permission_prompt', title, cwd, tool });
      };
      const key = origin === 'zcode' ? zcodeApprovals?.key(sessionId, body.zcodeTool) : undefined;
      if (origin === 'zcode' && !key) {
        showNativePrompt(origin);
        return send(res, 204);
      }
      const timeoutSec = typeof body.timeoutSec === 'number' && Number.isFinite(body.timeoutSec) && body.timeoutSec > 0
        ? Math.min(approvalTimeoutSec, body.timeoutSec) : approvalTimeoutSec;
      const create = (): HookApproval => {
        const id = randomUUID();
        if (origin && !routing.available) {
          showNativePrompt(origin);
          return { id, decision: Promise.resolve({ approvalId: id, action: 'defer', by: 'unavailable' }), waiters: 0 };
        }
        if (origin) routing.track(id);
        const decision = bus.requestApproval({
          id, sessionId, summary, detail, origin, timeoutSec, title, cwd, ...(suggestions.length ? { permissionSuggestions: suggestions } : {}),
          risk: origin ? 'unrated' : body.risk === 'low' || body.risk === 'high' ? body.risk : 'medium',
          turnId: typeof body.turnId === 'string' ? body.turnId : undefined,
        }, tool);
        if (origin) void decision.then(() => routing.forget(id));
        return { id, decision, waiters: 0 };
      };
      const approval = key && zcodeApprovals ? zcodeApprovals.getOrCreate(key, create) : create();
      approval.waiters++;
      res.once('close', () => {
        approval.waiters--;
        if (!res.writableEnded && approval.waiters === 0) {
          bus.decide({ approvalId: approval.id, action: 'reject', by: 'cancelled' });
        }
      });
      const decision = await approval.decision;
      if (decision.action === 'defer' || decision.by === 'timeout' || decision.by === 'session_end' || decision.by === 'cancelled') {
        return send(res, 204);
      }
      return send(res, 200, decision);
    }

    const m = path.match(/^\/api\/approvals\/([\w-]+)\/decide$/);
    if (req.method === 'POST' && m) {
      if (bus.mode === 'live' && !opts.operatorCredentials?.verify(req.headers['x-agentmast-operator-token'])) return send(res, 403, { error: 'authentication required' });
      const decision = readDecision(m[1], await readJson<unknown>(req));
      if (!decision) return send(res, 400, { error: 'invalid decision' });
      const ok = bus.decide({ ...decision, by: 'web' });
      return send(res, ok ? 200 : 404, ok ? { ok } : { error: 'approval not found or already handled' });
    }

    return send(res, 404, { error: 'not found' });
  }

  function serveStatic(res: ServerResponse, path: string) {
    const securityHeaders = {
      'content-security-policy': "frame-ancestors 'none'",
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
    };
    const dir = opts.webDir;
    if (!dir || !existsSync(join(dir, 'index.html'))) {
      res.writeHead(200, { ...securityHeaders, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache' });
      return res.end('AgentMast daemon is running. Web UI not built — run `npm run build`, or use the Vite dev server.');
    }
    let decoded: string;
    try { decoded = decodeURIComponent(path); } catch { return send(res, 400, { error: 'invalid path' }); }
    const root = resolve(dir);
    const safe = normalize(decoded).replace(/^(\.\.[/\\])+/, '').replace(/^[/\\]+/, '');
    let file = resolve(root, safe);
    if ((file !== root && !file.startsWith(root + sep)) || !existsSync(file) || statSync(file).isDirectory()) {
      file = join(root, 'index.html');
    }
    const ext = extname(file);
    res.writeHead(200, {
      ...securityHeaders,
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    createReadStream(file).pipe(res);
  }

  const wss = new WebSocketServer({ noServer: true });
  const managedWss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  server.on('upgrade', (req, socket, head) => {
    const port = (server.address() as import('node:net').AddressInfo).port;
    const origin = isAllowedOrigin(req.headers.origin, port);
    const token = validToken(req.headers['x-agentdeck-token'], opts.token);
    if (req.url === '/managed/ws') {
      if (!opts.operatorCredentials || !isAllowedHost(req.headers.host, port) || !origin || managedWss.clients.size >= 16) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      managedWss.handleUpgrade(req, socket, head, ws => managedWss.emit('connection', ws));
      return;
    }
    if (!isAllowedHost(req.headers.host, port) || req.url !== '/ws' || (req.headers.origin && !origin) || (!origin && !token)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req, origin ? 'web' : 'pty'));
  });

  managedWss.on('connection', (ws: WebSocket) => {
    let credential: string | undefined;
    let approvalCapable = false;
    let inputCapable = false;
    const unsubscribe = subscribeManaged(() => {
      if (!credential || ws.readyState !== ws.OPEN) return;
      if (!opts.operatorCredentials?.verify(credential)) { ws.terminate(); return; }
      ws.send(JSON.stringify({ type: 'snapshot', ...managedWireSnapshot() }));
    });
    const authenticationDeadline = setTimeout(() => { if (!credential) ws.terminate(); }, 5000).unref();
    const revalidate = setInterval(() => {
      if (credential && !opts.operatorCredentials?.verify(credential)) ws.terminate();
    }, 1000).unref();
    ws.on('error', () => { /* close handler cleans up */ });
    ws.on('message', raw => {
      if (credential) {
        if (!opts.operatorCredentials?.verify(credential)) ws.terminate();
        return;
      }
      let message: unknown;
      try { message = JSON.parse(String(raw)); } catch { ws.terminate(); return; }
      if (!message || typeof message !== 'object' || Array.isArray(message)
        || Object.keys(message).some(key => !['type', 'token', 'supportsApprovals', 'supportsInput'].includes(key)) || (message as Record<string, unknown>).type !== 'authenticate'
        || !opts.operatorCredentials?.verify((message as Record<string, unknown>).token)) {
        ws.terminate(); return;
      }
      credential = (message as { token: string }).token;
      clearTimeout(authenticationDeadline);
      if ((message as Record<string, unknown>).supportsApprovals === true) { approvalCapable = true; opts.sharedSessions?.setWebAvailable(true); opts.proxySessions?.setWebAvailable(true); }
      if ((message as Record<string, unknown>).supportsInput === true) { inputCapable = true; opts.sharedSessions?.setInputWebAvailable(true); }
      ws.send(JSON.stringify({ type: 'snapshot', ...managedWireSnapshot() }));
    });
    ws.on('close', () => { clearTimeout(authenticationDeadline); clearInterval(revalidate); unsubscribe(); if (approvalCapable) { opts.sharedSessions?.setWebAvailable(false); opts.proxySessions?.setWebAvailable(false); } if (inputCapable) opts.sharedSessions?.setInputWebAvailable(false); credential = undefined; });
  });

  wss.on('connection', (ws: WebSocket, _req: IncomingMessage, role: 'web' | 'pty') => {
    let operatorToken: string | undefined;
    const authorized = () => bus.mode === 'demo' || role === 'pty' || !!opts.operatorCredentials?.verify(operatorToken);
    const revokeTimer = setInterval(() => {
      if (operatorToken && !authorized()) {
        operatorToken = undefined;
        if (authorizedWebClients.delete(ws) && !authorizedWebClients.size) routing.setWebAvailable(false);
        if (inputClients.delete(ws) && !inputClients.size) inputs.setWebAvailable(false);
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ ...deckSnapshot(false), inputRequests: [], authorized: false, authRejected: true }));
      }
    }, 1000).unref();
    if (role === 'web') {
      webClients.set(ws, true);
      if (bus.mode === 'demo') routing.setWebAvailable(true);
      ws.on('pong', () => { if (webClients.has(ws)) webClients.set(ws, true); });
    }
    ws.send(JSON.stringify({ ...deckSnapshot(authorized()), inputRequests: role === 'web' && authorized() ? inputs.list() : [], authorized: authorized() }));
    for (const ds of bus.listDatasets()) ws.send(JSON.stringify({ type: 'token_dataset', dataset: ds }));
    const unsub = bus.subscribe((msg) => {
      if (role !== 'web' && (msg.type === 'input_request' || msg.type === 'input_resolved')) return;
      if (!authorized() && ['approval_created', 'approval_resolved', 'input_request', 'input_resolved', 'demo_phone_reply'].includes(msg.type)) return;
      if (ws.readyState !== ws.OPEN) return;
      if (msg.type === 'snapshot') { ws.send(JSON.stringify({ ...deckSnapshot(authorized()), inputRequests: role === 'web' && authorized() ? inputs.list() : [], authorized: authorized() })); return; }
      ws.send(JSON.stringify(!authorized() && msg.type === 'session_update' ? { ...msg, session: redactSession(msg.session) } : msg));
    });
    ws.on('message', (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (role !== 'web' || !msg) return;
      if (msg.type === 'hello' && typeof msg.operatorToken === 'string') {
        if (opts.operatorCredentials?.verify(msg.operatorToken)) {
          operatorToken = msg.operatorToken;
          if (role === 'web') { authorizedWebClients.add(ws); routing.setWebAvailable(true); }
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ ...deckSnapshot(true), inputRequests: inputs.list(), authorized: true }));
        } else if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ ...deckSnapshot(false), inputRequests: [], authorized: false, authRejected: true }));
        }
      }
      if (msg.type === 'hello' && msg.supportsInput === true && authorized()) {
        inputClients.add(ws);
        clearTimeout(inputDisconnectTimer);
        inputs.setWebAvailable(true);
      }
      if (msg.type === 'answer_input' && authorized() && inputClients.has(ws) && typeof msg.id === 'string') {
        if (!inputs.resolve(msg.id, msg.answers)) ws.send(JSON.stringify({ type: 'toast', text: 'This question is no longer pending or the answer is invalid.' }));
      }
      if (msg.type === 'decide' && authorized()) {
        const decision = readDecision(msg.decision?.approvalId, msg.decision);
        if (!decision) return;
        const by = bus.mode === 'demo' && msg.source === 'phone_mock' ? 'telegram' : 'web';
        if (!bus.decide({ ...decision, by })) ws.send(JSON.stringify({ type: 'toast', text: 'This approval is no longer pending.' }));
      }
      if (msg.type === 'demo_restart' && bus.mode === 'demo') opts.onClientMessage?.(msg, ws);
    });
    ws.on('close', () => {
      clearInterval(revokeTimer);
      if (authorizedWebClients.delete(ws) && !authorizedWebClients.size && bus.mode === 'live') routing.setWebAvailable(false);
      if (inputClients.delete(ws) && !inputClients.size) {
        inputDisconnectTimer = setTimeout(() => { if (!inputClients.size) inputs.setWebAvailable(false); }, 3000).unref();
      }
      if (webClients.delete(ws) && !webClients.size && bus.mode === 'demo') routing.setWebAvailable(false);
      unsub();
    });
    if (role === 'web' && !sawFirstClient) {
      sawFirstClient = true;
      opts.onFirstWebClient?.();
    }
  });

  const heartbeat = setInterval(() => {
    for (const [ws, alive] of webClients) {
      if (!alive) ws.terminate();
      else if (ws.readyState === ws.OPEN) {
        webClients.set(ws, false);
        ws.ping();
      }
    }
  }, 10_000).unref();

  return new Promise<{ url: string; close: () => void; clients: () => number; routing: ApprovalRouting; inputs: InputRequests; issueBootstrap: () => string }>((resolve, reject) => {
    server.once('error', error => {
      clearInterval(heartbeat);
      unsubscribeInputLifecycle();
      unsubscribeManagedObservations?.();
      bus.setManagedSessions([]);
      inputs.close();
      routing.close();
      reject(error);
    });
    server.listen(opts.port, host, () => {
      const port = (server.address() as import('node:net').AddressInfo).port;
      resolve({
        url: `http://${host}:${port}`,
        inputs,
        issueBootstrap: () => { if (!bootstrap) throw new Error('Dashboard bootstrap unavailable'); return bootstrap.issue(); },
        close: () => {
          clearInterval(heartbeat);
          bootstrap?.close();
          void opts.sharedSessions?.close().catch(() => {});
          routing.close();
          clearTimeout(inputDisconnectTimer);
          unsubscribeInputLifecycle();
          unsubscribeManagedObservations?.();
          bus.setManagedSessions([]);
          inputs.close();
          zcodeApprovals?.close();
          transcripts?.close();
          for (const ws of managedWss.clients) ws.terminate();
          managedWss.close();
          wss.close();
          server.close();
        },
        clients: () => webClients.size,
        routing,
      });
    });
  });
}
