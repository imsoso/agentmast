import { randomUUID } from 'node:crypto';

export type UpstreamRequest = Readonly<{
  generation: string;
  requestId: string | number;
  threadId: string;
  turnId: string;
}>;
type Phase = 'pending' | 'submitting' | 'expiring';
type Outcome = 'resolved' | 'expired' | 'invalidated' | 'unknown';
type Entry = {
  id: string;
  upstream: UpstreamRequest;
  phase: Phase;
  deadline: number;
  channels: Set<string>;
  timer?: NodeJS.Timeout;
  disconnectedAt?: number;
};
type Result = 'submitted' | 'submitting' | 'resolved' | 'expired' | 'invalidated' | 'unknown' | 'not_found';

/**
 * Owns the in-memory lifecycle only. The protocol adapter must validate every
 * decision and implement expire with a version-verified cancellation or turn
 * interrupt; recycle must stop the process before it can own another thread.
 * Never store request bodies or decisions here.
 */
export class RequestLifecycle {
  private readonly entries = new Map<string, Entry>();
  private readonly upstreamKeys = new Map<string, { generation: string; threadId: string; id: string }>();
  private readonly outcomes = new Map<string, Outcome>();
  private readonly deadGenerations = new Set<string>();
  private closed = false;

  constructor(private readonly options: {
    reconnectMs: number;
    settleMs: number;
    expire: (request: UpstreamRequest) => void | Promise<void>;
    recycle: (generation: string) => void;
    changed?: (id: string, phase: Phase | Outcome) => void;
  }) {
    if (!Number.isSafeInteger(options.reconnectMs) || options.reconnectMs < 1
      || !Number.isSafeInteger(options.settleMs) || options.settleMs < 1) throw new Error('Invalid request timing');
  }

  create(upstream: UpstreamRequest, ttlMs: number, channels: readonly string[]): string {
    if (this.closed) throw new Error('Request lifecycle is closed');
    if (!upstream.generation || upstream.generation.length > 128 || !upstream.threadId || upstream.threadId.length > 512 || !upstream.turnId || upstream.turnId.length > 512
      || (typeof upstream.requestId !== 'string' && (typeof upstream.requestId !== 'number' || !Number.isSafeInteger(upstream.requestId)))
      || (typeof upstream.requestId === 'string' && (!upstream.requestId || upstream.requestId.length > 512))
      || !Number.isSafeInteger(ttlMs) || ttlMs < 1 || ttlMs > 3_600_000 || channels.length > 16 || channels.some(channel => !channel || channel.length > 128)) {
      throw new Error('Invalid upstream request');
    }
    if (this.deadGenerations.has(upstream.generation)) throw new Error('Process generation is invalidated');
    if (this.entries.size >= 128) throw new Error('Too many pending requests');
    const key = this.key(upstream);
    if (this.upstreamKeys.size >= 4096) throw new Error('Request history limit reached');
    if (this.upstreamKeys.has(key)) throw new Error('Duplicate upstream request');
    const id = randomUUID();
    const entry: Entry = { id, upstream: { ...upstream }, phase: 'pending', deadline: Date.now() + ttlMs, channels: new Set(channels) };
    this.entries.set(id, entry);
    this.upstreamKeys.set(key, { generation: upstream.generation, threadId: upstream.threadId, id });
    this.schedule(entry);
    this.changed(id, 'pending');
    return id;
  }

  /** Called only after the adapter has checked identity, channel and decision. */
  submit(id: string, dispatch: (request: UpstreamRequest) => void | Promise<void>): Result {
    const entry = this.entries.get(id);
    if (!entry) return this.outcomes.get(id) ?? 'not_found';
    if (entry.phase !== 'pending') return 'submitting';
    if (this.due(entry)) { this.expire(entry); return 'expired'; }
    entry.phase = 'submitting';
    this.armSettle(entry);
    this.changed(id, 'submitting');
    if (this.entries.get(id) !== entry) return this.outcomes.get(id) ?? 'not_found';
    // A thrown or rejected write may still have reached upstream. Never retry.
    try { void Promise.resolve(dispatch(entry.upstream)).catch(() => {}); } catch { /* await terminal event */ }
    return 'submitted';
  }

  /** Reserve a response from the native client using its upstream identity.
   * The proxy must consume responses for known requests even when this returns
   * anything other than 'submitted'; forwarding them would duplicate a reply.
   */
  submitUpstream(generation: string, requestId: string | number, threadId: string, dispatch: (request: UpstreamRequest) => void | Promise<void>): Result {
    const known = this.upstreamKeys.get(JSON.stringify([generation, requestId]));
    if (!known || known.threadId !== threadId) return 'not_found';
    return this.submit(known.id, dispatch);
  }

  setChannel(id: string, channel: string, available: boolean): void {
    const entry = this.entries.get(id);
    if (!entry || entry.phase !== 'pending' || !channel || channel.length > 128 || (available && !entry.channels.has(channel) && entry.channels.size >= 16)) return;
    if (this.due(entry)) { this.expire(entry); return; }
    if (available) entry.channels.add(channel); else entry.channels.delete(channel);
    if (entry.channels.size) entry.disconnectedAt = undefined;
    this.schedule(entry);
  }

  resolved(generation: string, requestId: string | number, threadId: string): void {
    for (const entry of this.entries.values()) {
      const u = entry.upstream;
      if (u.generation === generation && u.threadId === threadId && u.requestId === requestId) this.finish(entry, entry.phase === 'expiring' ? 'expired' : 'resolved');
    }
  }

  turnCompleted(generation: string, threadId: string, turnId: string): void {
    for (const entry of this.entries.values()) {
      const u = entry.upstream;
      if (u.generation === generation && u.threadId === threadId && u.turnId === turnId) this.finish(entry, entry.phase === 'expiring' ? 'expired' : 'resolved');
    }
  }

  invalidate(generation: string): void {
    this.deadGenerations.add(generation);
    if (this.deadGenerations.size > 1024) { this.close(); return; }
    for (const entry of this.entries.values()) if (entry.upstream.generation === generation) this.finish(entry, 'invalidated');
    for (const [key, value] of this.upstreamKeys) if (value.generation === generation) this.upstreamKeys.delete(key);
  }

  close(): void {
    this.closed = true;
    this.upstreamKeys.clear();
    for (const entry of this.entries.values()) this.finish(entry, 'invalidated');
  }

  private key(request: UpstreamRequest): string { return JSON.stringify([request.generation, request.requestId]); }
  private changed(id: string, phase: Phase | Outcome): void { try { this.options.changed?.(id, phase); } catch { /* observers cannot break lifecycle */ } }

  private due(entry: Entry): boolean {
    const now = Date.now();
    return entry.deadline <= now || (entry.disconnectedAt !== undefined && entry.disconnectedAt + this.options.reconnectMs <= now);
  }

  private schedule(entry: Entry): void {
    clearTimeout(entry.timer);
    const now = Date.now();
    const remaining = Math.max(0, entry.deadline - now);
    if (!entry.channels.size) entry.disconnectedAt ??= now;
    const reconnectRemaining = entry.disconnectedAt === undefined ? remaining : Math.max(0, entry.disconnectedAt + this.options.reconnectMs - now);
    entry.timer = setTimeout(() => this.expire(entry), Math.min(remaining, reconnectRemaining)).unref();
  }

  private expire(entry: Entry): void {
    if (this.entries.get(entry.id) !== entry || entry.phase !== 'pending') return;
    entry.phase = 'expiring';
    this.armSettle(entry);
    this.changed(entry.id, 'expiring');
    if (this.entries.get(entry.id) !== entry) return;
    try { void Promise.resolve(this.options.expire(entry.upstream)).catch(() => {}); } catch { /* await terminal event */ }
  }

  private armSettle(entry: Entry): void {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (this.entries.get(entry.id) !== entry) return;
      // All requests from this process become invalid when its state is unknown.
      const generation = entry.upstream.generation;
      this.finish(entry, 'unknown');
      this.invalidate(generation);
      try { this.options.recycle(generation); } catch { /* no retry of a decision */ }
    }, this.options.settleMs).unref();
  }

  private finish(entry: Entry, outcome: Outcome): void {
    if (!this.entries.delete(entry.id)) return;
    clearTimeout(entry.timer);
    this.outcomes.set(entry.id, outcome);
    if (this.outcomes.size > 1024) this.outcomes.delete(this.outcomes.keys().next().value!);
    this.changed(entry.id, outcome);
  }
}
