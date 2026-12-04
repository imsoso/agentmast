import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { parseCommandApproval, parseFileApproval, commandDecision, type CommandReview, type FileReview } from './approval-context.js';
import { parsePermissionRequest, permissionDecision, type PermissionReview } from './permission-context.js';
import { parseCodexQuestions, codexAnswers, type CodexQuestion } from './user-input.js';
import { RequestLifecycle } from './request-lifecycle.js';
import { isAbsolute, join, resolve } from 'node:path';
import { CodexAppServer } from './app-server.js';
import type { TokenUsage } from '@agentdeck/shared';

type Thread = { id: string; cwd: string; status: 'open' | 'running' | 'disconnected'; turnId?: string; notice?: string; messages: Array<{ role: 'user' | 'assistant'; text: string }>; result?: string; tokens?: Partial<TokenUsage> };
type Approval = { id: string; threadId: string; view: CommandReview | FileReview | PermissionReview; contextHash?: string; status: 'pending' | 'submitting' | 'expiring' };
type Input = { id: string; threadId: string; questions: CodexQuestion[]; status: 'pending' | 'submitting' | 'expiring' };
type Listener = () => void;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Manages new and explicitly resumed Codex threads. */
export class SharedSessions {
  private server?: CodexAppServer;
  private starting?: Promise<CodexAppServer>;
  private readonly threads = new Map<string, Thread>();
  private readonly resuming = new Set<string>();
  private readonly hookIds = new Set<string>();
  private readonly fileItems = new Map<string, unknown>();
  private readonly permissionRequests = new Map<string, string>();
  private readonly streams = new Map<string, { itemId: string; message: Thread['messages'][number] }>();
  private readonly interrupting = new Set<string>();
  private readonly listeners = new Set<Listener>();
  private closed = false;
  private creating = 0;
  private generation = '';
  private webCount = 0;
  private inputWebCount = 0;
  private readonly inputs = new Map<string, Input>();
  private readonly approvals = new Map<string, Approval>();
  private readonly telegramDelivered = new Set<string>();
  private readonly lifecycle = new RequestLifecycle({
    reconnectMs: 5000, settleMs: 5000,
    expire: req => {
      if (req.generation === this.generation && this.permissionRequests.has(JSON.stringify([req.generation, req.requestId])) && this.server) {
        this.server.respond(req.requestId, { permissions:{}, scope:'turn' });
        return;
      }
      return this.interrupt(req.threadId, req.turnId);
    },
    recycle: generation => { if (generation === this.generation) this.server?.close(); },
    changed: (id, phase) => {
      const approval = this.approvals.get(id);
      if (!approval) {
        const input = this.inputs.get(id);
        if (!input) return;
        if (phase === 'pending' || phase === 'submitting' || phase === 'expiring') input.status = phase;
        else {
          this.telegramDelivered.delete(id);
          this.inputs.delete(id);
          const thread = this.threads.get(input.threadId);
          if (thread && phase === 'expired') thread.result = 'Question expired; turn interrupted';
          if (thread && phase === 'unknown') thread.result = 'Question result unknown';
        }
        this.changed();
        return;
      }
      if (phase === 'pending' || phase === 'submitting' || phase === 'expiring') approval.status = phase;
      else {
        this.telegramDelivered.delete(id);
        this.approvals.delete(id);
        for (const [key, value] of this.permissionRequests) if (value === id) this.permissionRequests.delete(key);
        const thread = this.threads.get(approval.threadId);
        if (thread && phase === 'expired') thread.result = approval.view.kind === 'permission' ? 'Permission request expired; no permissions granted' : 'Approval expired; turn interrupted';
        if (thread && phase === 'unknown') thread.result = 'Approval result unknown';
      }
      this.changed();
    },
  });

  constructor(private readonly executable?: string, private readonly home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'))) {}

  snapshot(): { threads: Thread[]; approvals: Approval[]; inputs: Input[] } {
    return { threads: [...this.threads.values()].map(thread => ({ ...thread, ...(thread.tokens ? { tokens: { ...thread.tokens } } : {}), messages: thread.messages.map(message => ({ ...message })) })), approvals: [...this.approvals.values()].map(approval => ({ ...approval, view: approval.view.kind === 'command' ? { ...approval.view, available: [...approval.view.available], ...(approval.view.execPolicyPrefix ? { execPolicyPrefix: [...approval.view.execPolicyPrefix] } : {}) } : approval.view.kind === 'file' ? { ...approval.view, changes: approval.view.changes.map(change => ({ ...change })), available: [...approval.view.available] } : { ...approval.view, choices: approval.view.choices.map(choice => ({ ...choice })), available: [...approval.view.available] } })), inputs: [...this.inputs.values()].map(input => ({ ...input, questions: input.questions.map(question => ({ ...question, options: question.options?.map(option => ({ ...option })) ?? null })) })) };
  }
  suppressCodexHook(threadId: string): boolean { return this.threads.has(threadId) || this.hookIds.has(threadId); }
  subscribe(listener: Listener): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private changed(): void { for (const listener of this.listeners) { try { listener(); } catch { /* isolate subscribers */ } } }

  async create(cwd: string): Promise<Thread> {
    if (this.closed) throw new Error('Session manager is closed');
    if (!isAbsolute(cwd) || cwd.length > 4096 || cwd.includes('\0')) throw new Error('Invalid working directory');
    if (this.threads.size + this.creating >= 32) throw new Error('Session limit reached');
    this.creating++;
    try {
      const server = await this.getServer();
      if (this.closed) throw new Error('Session manager is closed');
      const result = await server.request('thread/start', { cwd });
      const thread = result && typeof result === 'object' ? (result as { thread?: { id?: unknown; sessionId?: unknown; cwd?: unknown; ephemeral?: unknown } }).thread : undefined;
      if (!thread || typeof thread.id !== 'string' || !uuid.test(thread.id) || typeof thread.cwd !== 'string'
        || !isAbsolute(thread.cwd) || thread.ephemeral !== false || this.threads.has(thread.id)) {
        server.close();
        throw new Error('Invalid thread/start response');
      }
      if (this.closed || this.server !== server) throw new Error('Codex app-server exited');
      const session: Thread = { id: thread.id, cwd: thread.cwd, status: 'open', messages: [] };
      if (typeof thread.sessionId === 'string' && thread.sessionId.length <= 512) this.hookIds.add(thread.sessionId);
      this.threads.set(thread.id, session);
      this.changed();
      return { ...session };
    } finally { this.creating--; }
  }

  async listRecent(): Promise<Array<{ id: string; cwd: string; title: string }>> {
    if (this.closed) throw new Error('Session manager is closed');
    const server = await this.getServer();
    const result = await server.request('thread/list', { limit: 25, sortKey: 'updated_at' }) as { data?: unknown };
    if (!Array.isArray(result?.data)) throw new Error('Invalid thread/list response');
    return result.data.slice(0, 25).flatMap((value: any) => {
      if (!value || typeof value.id !== 'string' || !uuid.test(value.id) || typeof value.cwd !== 'string' || !isAbsolute(value.cwd) || value.ephemeral !== false) return [];
      const title = typeof value.name === 'string' && value.name.trim() ? value.name : typeof value.preview === 'string' ? value.preview : '';
      return [{ id: value.id, cwd: value.cwd.slice(0, 4096), title: title.slice(0, 200) }];
    });
  }

  async resume(threadId: string): Promise<Thread> {
    const existing = this.threads.get(threadId);
    if (this.closed || !uuid.test(threadId) || (existing && existing.status !== 'disconnected') || this.resuming.has(threadId)) throw new Error('Session cannot be resumed');
    if (!existing && this.threads.size + this.creating >= 32) throw new Error('Session limit reached');
    this.creating++;
    this.resuming.add(threadId);
    try {
      const server = await this.getServer();
      const read = await server.request('thread/read', { threadId, includeTurns: true }) as { thread?: Record<string, any> };
      const previous = read?.thread;
      if (!previous || previous.id !== threadId || !['notLoaded', 'idle'].includes(previous.status?.type)) throw new Error('Session is active or unavailable');
      const response = await server.request('thread/resume', { threadId }) as { thread?: Record<string, any> };
      const thread = response?.thread;
      if (!thread || thread.id !== threadId || typeof thread.cwd !== 'string' || !isAbsolute(thread.cwd) || thread.ephemeral !== false
        || thread.status?.type === 'active' || this.closed || this.server !== server) throw new Error('Session cannot be resumed');
      const messages: Thread['messages'] = [];
      for (const turn of Array.isArray(previous.turns) ? previous.turns : []) {
        for (const item of Array.isArray(turn?.items) ? turn.items : []) {
          if (item?.type === 'agentMessage' && typeof item.text === 'string') messages.push({ role: 'assistant', text: item.text.slice(0, 16_000) });
          if (item?.type === 'userMessage' && Array.isArray(item.content)) {
            const text = item.content.filter((v: any) => v?.type === 'text' && typeof v.text === 'string').map((v: any) => v.text).join('\n').slice(0, 16_000);
            if (text) messages.push({ role: 'user', text });
          }
        }
      }
      const session: Thread = { id: threadId, cwd: thread.cwd, status: 'open', messages: messages.slice(-40) };
      if (typeof thread.sessionId === 'string' && thread.sessionId.length <= 512) this.hookIds.add(thread.sessionId);
      this.threads.set(threadId, session);
      this.changed();
      return { ...session, messages: [...session.messages] };
    } finally { this.resuming.delete(threadId); this.creating--; }
  }

  setWebAvailable(available: boolean): void {
    this.webCount = Math.max(0, this.webCount + (available ? 1 : -1));
    for (const id of this.approvals.keys()) this.lifecycle.setChannel(id, 'web', this.webCount > 0);
  }

  setInputWebAvailable(available: boolean): void {
    this.inputWebCount = Math.max(0, this.inputWebCount + (available ? 1 : -1));
    for (const id of this.inputs.keys()) this.lifecycle.setChannel(id, 'web-input', this.inputWebCount > 0);
  }

  async send(threadId: string, text: string): Promise<void> {
    const thread = this.threads.get(threadId);
    if (!thread || thread.status !== 'open' || !this.server) throw new Error('Session is not available');
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 32_768) throw new Error('Invalid message');
    const server = this.server;
    thread.status = 'running';
    thread.result = undefined;
    thread.notice = undefined;
    thread.messages.push({ role: 'user', text });
    if (thread.messages.length > 40) thread.messages.shift();
    this.changed();
    try {
      const result = await server.request('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] });
      const turn = (result as { turn?: { id?: unknown } })?.turn;
      if (typeof turn?.id !== 'string' || !turn.id) throw new Error('Invalid turn response');
      // A terminal notification may have arrived before the response.
      if (thread.status === 'running' && !thread.turnId) thread.turnId = turn.id;
    } catch (error) {
      // A failed write may have started a turn: do not replay or mark it idle.
      server.close();
      throw error;
    }
  }

  async stop(threadId: string): Promise<void> {
    const thread = this.threads.get(threadId);
    if (!thread || thread.status !== 'running' || !thread.turnId || !this.server || this.interrupting.has(threadId)) throw new Error('No interruptible turn');
    const turnId = thread.turnId;
    const server = this.server;
    this.interrupting.add(threadId);
    thread.notice = 'Interrupting turn';
    this.changed();
    const timer = setTimeout(() => { if (thread.turnId === turnId) server.close(); }, 5000).unref();
    try { await this.interrupt(threadId, turnId); } catch (error) { clearTimeout(timer); server.close(); throw error; }
  }

  decide(threadId: string, id: string, decision: unknown, contextHash?: unknown, selection?: unknown, scope?: unknown): string {
    const approval = this.approvals.get(id);
    if (!approval || approval.threadId !== threadId || !this.server || !this.webCount) return 'not_found';
    if (approval.view.kind !== 'permission' && (selection !== undefined || scope !== undefined)) return 'invalid';
    const sameContext = typeof contextHash === 'string' && /^[a-f0-9]{64}$/.test(contextHash) && contextHash === approval.contextHash;
    const result = approval.view.kind === 'command'
      ? commandDecision(approval.view, decision, { complete: true, sessionScope: sameContext, persistentPrefix: sameContext })
      : approval.view.kind === 'permission'
        ? (decision === 'decline' || sameContext ? permissionDecision(approval.view, decision, selection, scope) : undefined)
        : decision === 'decline' && approval.view.available.includes('decline') ? { decision: 'decline' }
          : (decision === 'accept' || decision === 'acceptForSession') && approval.view.available.includes(decision) && approval.view.contextComplete && sameContext ? { decision } : undefined;
    if (!result) return 'invalid';
    const server = this.server;
    return this.lifecycle.submit(id, req => server.respond(req.requestId, result));
  }

  answer(threadId: string, id: string, answers: unknown): string {
    const input = this.inputs.get(id);
    if (!input || input.threadId !== threadId || !this.server || !this.inputWebCount) return 'not_found';
    const response = codexAnswers(input.questions, answers);
    if (!response) return 'invalid';
    const server = this.server;
    return this.lifecycle.submit(id, req => server.respond(req.requestId, response));
  }

  telegramDelivery(id: string, delivered: boolean): void {
    if (delivered && (this.approvals.has(id) || this.inputs.has(id))) this.telegramDelivered.add(id);
    else this.telegramDelivered.delete(id);
    this.lifecycle.setChannel(id, 'telegram', delivered && this.telegramDelivered.has(id));
  }

  decideTelegram(threadId: string, id: string, decision: string, contextHash: string): string {
    const approval = this.approvals.get(id);
    if (!approval || approval.threadId !== threadId || approval.view.kind === 'permission' || !this.server || !this.telegramDelivered.has(id)) return 'not_found';
    const hash = createHash('sha256').update(JSON.stringify(approval.view)).digest('hex');
    if (hash !== contextHash || !['accept', 'acceptForSession', 'decline', 'cancel', 'acceptPrefix'].includes(decision)) return 'invalid';
    const response = approval.view.kind === 'command'
      ? commandDecision(approval.view, decision, { complete: true, sessionScope: true, persistentPrefix: true })
      : decision === 'decline' && approval.view.available.includes('decline') ? { decision: 'decline' }
        : decision === 'accept' && approval.view.available.includes('accept') && approval.view.contextComplete && approval.contextHash === hash ? { decision: 'accept' } : undefined;
    if (!response) return 'invalid';
    const server = this.server;
    return this.lifecycle.submit(id, req => server.respond(req.requestId, response));
  }

  permissionTelegram(threadId: string, id: string, decision: string, selection: unknown, contextHash: string, scope: unknown = 'turn'): string {
    const approval = this.approvals.get(id);
    if (!approval || approval.threadId !== threadId || approval.view.kind !== 'permission' || !this.server || !this.telegramDelivered.has(id)) return 'not_found';
    if (createHash('sha256').update(JSON.stringify(approval.view)).digest('hex') !== contextHash || approval.contextHash !== contextHash) return 'invalid';
    const response = permissionDecision(approval.view, decision, selection, scope);
    if (!response) return 'invalid';
    const server = this.server;
    return this.lifecycle.submit(id, req => server.respond(req.requestId, response));
  }

  answerTelegram(threadId: string, id: string, answers: unknown, contextHash: string): string {
    const input = this.inputs.get(id);
    if (!input || input.threadId !== threadId || !this.server || !this.telegramDelivered.has(id) || input.questions.some(q => q.isSecret)) return 'not_found';
    if (createHash('sha256').update(JSON.stringify(input.questions)).digest('hex') !== contextHash) return 'invalid';
    const response = codexAnswers(input.questions, answers);
    if (!response) return 'invalid';
    const server = this.server;
    return this.lifecycle.submit(id, req => server.respond(req.requestId, response));
  }

  private async interrupt(threadId: string, turnId: string): Promise<void> {
    if (!this.server) return;
    await this.server.request('turn/interrupt', { threadId, turnId });
  }

  private notification(method: string, params: unknown): void {
    if (!params || typeof params !== 'object') return;
    const p = params as Record<string, any>;
    const thread = typeof p.threadId === 'string' ? this.threads.get(p.threadId) : undefined;
    if (!thread) return;
    if (method === 'thread/tokenUsage/updated' && typeof p.turnId === 'string' && p.turnId === thread.turnId) {
      const total = p.tokenUsage?.total;
      const values = [total?.inputTokens, total?.outputTokens, total?.cachedInputTokens, total?.cacheWriteInputTokens ?? 0];
      if (values.every(value => Number.isSafeInteger(value) && value >= 0) && values[2] + values[3] <= values[0]) {
        thread.tokens = { input: values[0] - values[2] - values[3], output: values[1], cacheRead: values[2], ...(total.cacheWriteInputTokens === undefined ? {} : { cacheCreation: values[3] }) };
        this.changed();
      }
    }
    if (method === 'turn/started' && thread.status === 'running' && typeof p.turn?.id === 'string') thread.turnId = p.turn.id;
    if (method === 'item/started' && p.turnId === thread.turnId && p.item?.type === 'fileChange' && typeof p.item.id === 'string') {
      const key = JSON.stringify([thread.id, p.turnId, p.item.id]);
      if (Buffer.byteLength(JSON.stringify(p)) <= 128 * 1024) {
        this.fileItems.set(key, p);
        if (this.fileItems.size > 128) this.fileItems.delete(this.fileItems.keys().next().value!);
      }
    }
    if (method === 'item/fileChange/patchUpdated' && p.turnId === thread.turnId && typeof p.itemId === 'string') {
      const key = JSON.stringify([thread.id, p.turnId, p.itemId]);
      const previous = this.fileItems.get(key) as { item?: Record<string, unknown> } | undefined;
      if (previous?.item && Array.isArray(p.changes)) {
        const updated = { ...previous, item: { ...previous.item, changes: p.changes } };
        if (Buffer.byteLength(JSON.stringify(updated)) <= 128 * 1024) this.fileItems.set(key, updated);
        else this.fileItems.delete(key);
      } else this.fileItems.delete(key);
      for (const approval of this.approvals.values()) if (approval.view.kind === 'file' && approval.view.threadId === thread.id
        && approval.view.turnId === p.turnId && approval.view.itemId === p.itemId) {
        if (approval.status !== 'pending') { this.server?.close(); return; }
        approval.view = { ...approval.view, contextComplete: false, available: ['decline'] };
        approval.contextHash = undefined;
        this.changed();
      }
    }

    if (method === 'serverRequest/resolved' && (typeof p.requestId === 'string' || typeof p.requestId === 'number')) this.lifecycle.resolved(this.generation, p.requestId, thread.id);
    if (method === 'error' && p.turnId === thread.turnId) {
      thread.notice = p.willRetry === true ? 'Codex connection error; retrying' : 'Codex reported an error';
      this.changed();
    }
    if (method === 'item/agentMessage/delta' && p.turnId === thread.turnId && typeof p.itemId === 'string' && typeof p.delta === 'string') {
      let stream = this.streams.get(thread.id);
      if (!stream || stream.itemId !== p.itemId) {
        const message: Thread['messages'][number] = { role: 'assistant', text: '' };
        thread.messages.push(message);
        if (thread.messages.length > 40) thread.messages.shift();
        stream = { itemId: p.itemId, message };
        this.streams.set(thread.id, stream);
      }
      if (stream.message.text.length < 16_000) stream.message.text = (stream.message.text + p.delta).slice(0, 16_000);
      this.changed();
    }
    if (method === 'item/completed' && p.turnId === thread.turnId && p.item?.type === 'agentMessage' && typeof p.item.text === 'string') {
      const text = p.item.text.length > 16_000 ? `${p.item.text.slice(0, 16_000)}\n[Message truncated]` : p.item.text;
      const stream = this.streams.get(thread.id);
      if (stream && stream.itemId === p.item.id) { stream.message.text = text; this.streams.delete(thread.id); }
      else { thread.messages.push({ role: 'assistant', text }); if (thread.messages.length > 40) thread.messages.shift(); }
      this.changed();
    }
    if (method === 'item/completed' && typeof p.item?.id === 'string') {
      this.fileItems.delete(JSON.stringify([thread.id, p.turnId, p.item.id]));
      for (const approval of this.approvals.values()) if (approval.view.kind === 'file' && approval.status === 'pending'
        && approval.view.threadId === thread.id && approval.view.turnId === p.turnId && approval.view.itemId === p.item.id) {
        approval.view = { ...approval.view, contextComplete: false, available: [] };
        approval.contextHash = undefined;
        this.changed();
      }
    }
    if (method === 'turn/completed' && p.turn?.id === thread.turnId) {
      for (const key of this.fileItems.keys()) { const parts = JSON.parse(key) as string[]; if (parts[0] === thread.id && parts[1] === thread.turnId) this.fileItems.delete(key); }
      this.lifecycle.turnCompleted(this.generation, thread.id, thread.turnId!);
      thread.turnId = undefined;
      thread.notice = undefined;
      this.interrupting.delete(thread.id);
      this.streams.delete(thread.id);
      thread.status = 'open';
      const result = typeof p.turn.status === 'string' ? p.turn.status : 'unknown';
      thread.result = thread.result ? `${thread.result} (${result})` : result;
      this.changed();
    }
  }

  private request(id: string | number, method: string, params: unknown): void {
    const p = params && typeof params === 'object' ? params as Record<string, unknown> : undefined;
    const thread = typeof p?.threadId === 'string' ? this.threads.get(p.threadId) : undefined;
    if (!thread || thread.status !== 'running' || typeof p?.turnId !== 'string' || (thread.turnId && thread.turnId !== p.turnId)) { this.server?.close(); return; }
    thread.turnId = p.turnId;
    if (method === 'item/permissions/requestApproval' && this.server?.supportsPermissionApprovals) {
      const view = parsePermissionRequest(params, true, this.server.supportsPermissionSession);
      const approvalId = this.lifecycle.create({ generation:this.generation, requestId:id, threadId:thread.id, turnId:p.turnId }, 120_000, this.webCount ? ['web'] : []);
      const contextHash = createHash('sha256').update(JSON.stringify(view)).digest('hex');
      this.permissionRequests.set(JSON.stringify([this.generation, id]), approvalId);
      this.approvals.set(approvalId, { id:approvalId, threadId:thread.id, view, contextHash, status:'pending' });
      this.changed();
      return;
    }
    if (method === 'item/fileChange/requestApproval' && this.server?.supportsFileApprovals) {
      const key = JSON.stringify([thread.id, p.turnId, p.itemId]);
      const view = parseFileApproval(params, this.fileItems.get(key), true, this.server.supportsExtendedFileApprovals);
      const approvalId = this.lifecycle.create({ generation: this.generation, requestId: id, threadId: thread.id, turnId: p.turnId }, 120_000, this.webCount ? ['web'] : []);
      const contextHash = createHash('sha256').update(JSON.stringify(view)).digest('hex');
      this.approvals.set(approvalId, { id: approvalId, threadId: thread.id, view, contextHash, status: 'pending' });
      this.changed();
      return;
    }
    if (method === 'item/tool/requestUserInput' && this.server?.supportsBlockingQuestions) {
      const questions = parseCodexQuestions(params);
      if (questions) {
        const inputId = this.lifecycle.create({ generation: this.generation, requestId: id, threadId: thread.id, turnId: p.turnId }, 120_000, this.inputWebCount ? ['web-input'] : []);
        this.inputs.set(inputId, { id: inputId, threadId: thread.id, questions, status: 'pending' });
        this.changed();
        return;
      }
    }
    // Unsupported request types are interrupted, never silently approved or answered.
    if (method !== 'item/commandExecution/requestApproval') {
      const server = this.server;
      thread.result = 'Unsupported approval or question; interrupting turn';
      this.changed();
      void this.interrupt(thread.id, p.turnId).catch(() => server?.close());
      setTimeout(() => { if (thread.turnId === p.turnId) server?.close(); }, 5000).unref();
      return;
    }
    let view: CommandReview;
    try { view = parseCommandApproval(params); } catch { this.server?.close(); return; }
    const approvalId = this.lifecycle.create({ generation: this.generation, requestId: id, threadId: thread.id, turnId: p.turnId }, 120_000, this.webCount ? ['web'] : []);
    const contextHash = createHash('sha256').update(JSON.stringify(view)).digest('hex');
    this.approvals.set(approvalId, { id: approvalId, threadId: thread.id, view, contextHash, status: 'pending' });
    this.changed();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.lifecycle.close();
    const starting = this.starting;
    const server = this.server ?? (starting ? await starting.catch(() => undefined) : undefined);
    if (server) await server.shutdown();
    this.disconnect(server);
  }

  private async getServer(): Promise<CodexAppServer> {
    if (this.server) return this.server;
    if (!this.starting) {
      const starting = CodexAppServer.start({ executable: this.executable, codexHome: this.home, experimental: true }).then(server => {
        this.server = server;
        this.generation = randomUUID();
        server.setHandlers({ request: req => this.request(req.id, req.method, req.params), notification: (method, params) => this.notification(method, params) });
        server.onExit(() => this.disconnect(server));
        return server;
      });
      this.starting = starting;
      void starting.finally(() => { if (this.starting === starting) this.starting = undefined; }).catch(() => {});
    }
    return this.starting;
  }

  private disconnect(server?: CodexAppServer): void {
    if (server && this.server !== server) return;
    this.server = undefined;
    this.fileItems.clear();
    this.permissionRequests.clear();
    this.streams.clear();
    this.interrupting.clear();
    if (this.generation) this.lifecycle.invalidate(this.generation);
    let changed = false;
    for (const thread of this.threads.values()) if (thread.status !== 'disconnected') { thread.status = 'disconnected'; changed = true; }
    if (changed) this.changed();
  }
}
