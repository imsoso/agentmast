import { randomBytes } from 'node:crypto';
import type { OperatorCredentials } from './operator-credentials.js';

const TICKET_TTL_MS = 120_000;
const MAX_PENDING = 8;

/** Single-use capabilities are issued only to an authenticated local CLI. */
export class OperatorBootstrap {
  private readonly tickets = new Map<string, number>();
  constructor(private readonly credentials: OperatorCredentials) {}
  issue(): string {
    this.expire();
    if (this.tickets.size >= MAX_PENDING) throw new Error('Too many pending dashboard launches');
    const ticket = randomBytes(32).toString('hex');
    this.tickets.set(ticket, Date.now() + TICKET_TTL_MS);
    return ticket;
  }
  claim(ticket: unknown): string | undefined {
    this.expire();
    if (typeof ticket !== 'string' || !/^[a-f0-9]{64}$/.test(ticket) || !this.tickets.delete(ticket)) return;
    return this.credentials.loadOrIssue();
  }
  close(): void { this.tickets.clear(); }
  private expire(): void { for (const [ticket, expires] of this.tickets) if (expires <= Date.now()) this.tickets.delete(ticket); }
}
