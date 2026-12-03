import { randomBytes, randomInt } from 'node:crypto';
import type { OperatorCredentials } from './operator-credentials.js';

const TTL_MS = 120_000;
const MAX_PENDING = 8;
type Pending = { code: string; expires: number; token?: string };

/** In-memory, single-use pairing. The opaque claim ID is a bearer capability. */
export class OperatorPairing {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly credentials: OperatorCredentials) {}

  begin(): { id: string; code: string; expiresAt: number } {
    this.expire();
    if (this.pending.size >= MAX_PENDING) throw new Error('Too many pending pairings');
    let code: string;
    do { code = String(randomInt(1_000_000)).padStart(6, '0'); }
    while ([...this.pending.values()].some(entry => entry.code === code));
    const id = randomBytes(32).toString('hex');
    const expiresAt = Date.now() + TTL_MS;
    this.pending.set(id, { code, expires: expiresAt });
    return { id, code, expiresAt };
  }

  confirm(code: unknown): boolean {
    this.expire();
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return false;
    const entry = [...this.pending.values()].find(value => value.code === code && !value.token);
    if (!entry) return false;
    entry.token = this.credentials.loadOrIssue();
    return true;
  }

  claim(id: unknown): { status: 'waiting' | 'expired' } | { status: 'approved'; token: string } {
    this.expire();
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return { status: 'expired' };
    const entry = this.pending.get(id);
    if (!entry) return { status: 'expired' };
    if (!entry.token) return { status: 'waiting' };
    this.pending.delete(id);
    if (!this.credentials.verify(entry.token)) return { status: 'expired' };
    return { status: 'approved', token: entry.token };
  }

  cancel(id: unknown): void { if (typeof id === 'string') this.pending.delete(id); }
  close(): void { this.pending.clear(); }
  private expire(): void { for (const [id, entry] of this.pending) if (entry.expires <= Date.now()) this.pending.delete(id); }
}
