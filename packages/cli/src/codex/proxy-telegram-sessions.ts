import { isAbsolute } from 'node:path';
import type { TokenUsage } from '@agentdeck/shared';
import type { CommandReview } from './approval-context.js';
import type { PermissionReview } from './permission-context.js';
import { attachCommandArbitration } from './proxy-command-arbitration.js';
import type { ProxyConnection } from './proxy-transport.js';

type Approval = { id: string; threadId: string; view: CommandReview | PermissionReview; contextHash: string; status: 'pending' | 'submitting' };
type Thread = { id: string; cwd: string; status: 'open' | 'running' | 'disconnected'; messages: Array<{ role: 'user' | 'assistant'; text: string }>; native: true; tokens?: Partial<TokenUsage>; turnId?: string };
type OwnedThread = { thread: Thread; owner: ProxyConnection; aliases: Set<string> };
const validThread = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
type Entry = { approval: Approval; decide: (id: string, decision: unknown, hash: string, selection?: unknown, scope?: unknown) => string; delivered: boolean };

/** Supplies proxied command requests to the existing managed Telegram renderer. */
export class ProxyTelegramSessions {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly threads = new Map<string, OwnedThread>();
  private webCount = 0;

  attach(connection: ProxyConnection): void {
    const ids = new Set<string>();
    const pending = new Map<string, string>();
    const register = (raw: unknown) => {
      if (!object(raw) || !validThread(raw.id) || typeof raw.cwd !== 'string' || !isAbsolute(raw.cwd) || raw.cwd.length > 4096 || raw.ephemeral === true) return;
      const existing = this.threads.get(raw.id);
      if (existing && existing.owner !== connection && existing.thread.status !== 'disconnected') return;
      if (!existing && this.threads.size >= 128) return;
      const thread: Thread = existing?.thread ?? { id: raw.id, cwd: raw.cwd, status: 'open', native: true, messages: [] };
      thread.cwd = raw.cwd;
      if (thread.status === 'disconnected') thread.status = 'open';
      const aliases = existing?.owner === connection ? existing.aliases : new Set<string>();
      if (typeof raw.sessionId === 'string' && raw.sessionId.length <= 512) aliases.add(raw.sessionId);
      this.threads.set(raw.id, { thread, owner: connection, aliases });
      this.changed();
    };
    const arbitration = attachCommandArbitration(connection, {
      publish: ({ id, view, contextHash }) => {
        const current = this.threads.get(view.threadId);
        if (current && current.owner !== connection && current.thread.status !== 'disconnected') return;
        if ((!current || current.owner !== connection) && view.cwd) register({ id: view.threadId, cwd: view.cwd });
        const owned = this.threads.get(view.threadId);
        if (owned?.owner !== connection) return;
        owned.thread.status = 'running'; owned.thread.turnId = view.turnId;
        ids.add(id);
        this.entries.set(id, { approval: { id, threadId: view.threadId, view, contextHash, status: 'pending' }, decide: arbitration.decide, delivered: false });
        this.changed();
      },
      changed: (id, phase) => {
        const entry = this.entries.get(id);
        if (!entry) return;
        if (phase === 'submitting') entry.approval.status = 'submitting';
        else if (phase !== 'pending') { this.entries.delete(id); ids.delete(id); }
        this.changed();
      },
    });
    const onMessage = connection.onMessage;
    connection.onMessage = (direction, data, binary) => {
      if (!binary) {
        let message: unknown;
        try { message = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]).toString('utf8')); } catch { /* transparent passthrough */ }
        if (object(message)) {
          if (direction === 'client' && (message.method === 'thread/start' || message.method === 'thread/resume') && (typeof message.id === 'string' || typeof message.id === 'number') && pending.size < 128) pending.set(JSON.stringify(message.id), message.method);
          if (direction === 'upstream') {
            if (message.method === undefined && (typeof message.id === 'string' || typeof message.id === 'number')) {
              const id = JSON.stringify(message.id);
              if (pending.delete(id) && object(message.result)) register(message.result.thread);
            }
            if (object(message.params) && validThread(message.params.threadId)) {
              const owned = this.threads.get(message.params.threadId);
              if (owned?.owner === connection) {
                const thread = owned.thread;
                if (message.method === 'turn/started' && object(message.params.turn) && typeof message.params.turn.id === 'string') { thread.status = 'running'; thread.turnId = message.params.turn.id; this.changed(); }
                if (message.method === 'turn/completed' && object(message.params.turn) && message.params.turn.id === thread.turnId) { thread.status = 'open'; thread.turnId = undefined; this.changed(); }
                if (message.method === 'thread/tokenUsage/updated' && message.params.turnId === thread.turnId && object(message.params.tokenUsage?.total)) {
                  const total = message.params.tokenUsage.total;
                  const values = [total.inputTokens, total.outputTokens, total.cachedInputTokens, total.cacheWriteInputTokens ?? 0];
                  if (values.every(value => Number.isSafeInteger(value) && value >= 0) && values[2] + values[3] <= values[0]) {
                    thread.tokens = { input: values[0] - values[2] - values[3], output: values[1], cacheRead: values[2], ...(total.cacheWriteInputTokens === undefined ? {} : { cacheCreation: values[3] }) };
                    this.changed();
                  }
                }
              }
            }
          }
        }
      }
      return onMessage?.(direction, data, binary);
    };
    const onClose = connection.onClose;
    connection.onClose = () => {
      onClose?.();
      for (const owned of this.threads.values()) if (owned.owner === connection) { owned.thread.status = 'disconnected'; owned.thread.turnId = undefined; }
      for (const id of ids) this.entries.delete(id);
      ids.clear();
      this.changed();
    };
  }

  snapshot() {
    return { threads: [...this.threads.values()].map(({ thread }) => structuredClone(thread)), approvals: [...this.entries.values()].map(({ approval }) => ({ ...approval, view: structuredClone(approval.view) })), inputs: [] };
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  suppressCodexHook(id: string): boolean { return [...this.threads.values()].some(({ thread, aliases }) => thread.status !== 'disconnected' && (thread.id === id || aliases.has(id))); }
  setWebAvailable(available: boolean): void { this.webCount = Math.max(0, this.webCount + (available ? 1 : -1)); }
  decide(threadId: string, id: string, decision: unknown, contextHash?: unknown, selection?: unknown, scope?: unknown): string {
    const entry = this.entries.get(id);
    if (!entry || !this.webCount || entry.approval.status !== 'pending' || entry.approval.threadId !== threadId) return 'not_found';
    if (typeof contextHash !== 'string') return 'invalid';
    return entry.decide(id, decision, contextHash, selection, scope);
  }
  telegramDelivery(id: string, delivered: boolean): void { const entry = this.entries.get(id); if (entry) entry.delivered = delivered; }
  decideTelegram(threadId: string, id: string, decision: string, contextHash: string): string {
    const entry = this.entries.get(id);
    if (!entry || !entry.delivered || entry.approval.status !== 'pending' || entry.approval.threadId !== threadId) return 'not_found';
    if (!['accept', 'acceptForSession', 'decline', 'cancel', 'acceptPrefix'].includes(decision)) return 'invalid';
    return entry.decide(id, decision, contextHash);
  }
  permissionTelegram(threadId: string, id: string, decision: string, selection: unknown, contextHash: string, scope: unknown = 'turn'): string {
    const entry = this.entries.get(id);
    if (!entry || !entry.delivered || entry.approval.status !== 'pending' || entry.approval.threadId !== threadId || entry.approval.view.kind !== 'permission') return 'not_found';
    return entry.decide(id, decision, contextHash, selection, scope);
  }
  answerTelegram(): string { return 'not_found'; }
  private changed(): void { for (const listener of this.listeners) { try { listener(); } catch { /* isolate consumers */ } } }
}
