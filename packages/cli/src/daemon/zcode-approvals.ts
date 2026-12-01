import type { Decision } from '@agentdeck/shared';
import { HOOK_APPROVAL_WAIT_MS } from '../approval-limits.js';

export interface HookApproval {
  id: string;
  decision: Promise<Decision>;
  waiters: number;
}

export class ZCodeApprovals {
  private approvals = new Map<string, HookApproval & { expiresAt?: number }>();
  private timer = setInterval(() => this.expire(), 60_000).unref();

  key(sessionId: string, payload: unknown): string | undefined {
    if (!payload || typeof payload !== 'object') return;
    const { id, fingerprint } = payload as Record<string, unknown>;
    if (typeof id !== 'string' || !id.trim() || id.length > 512) return;
    if (typeof fingerprint !== 'string' || !/^[\da-f]{64}$/.test(fingerprint)) return;
    return JSON.stringify([sessionId, id, fingerprint]);
  }

  getOrCreate(key: string, create: () => HookApproval): HookApproval {
    const now = Date.now();
    const current = this.approvals.get(key);
    if (current && (current.expiresAt === undefined || current.expiresAt > now)) return current;
    const entry: HookApproval & { expiresAt?: number } = create();
    this.approvals.set(key, entry);
    void entry.decision.then(() => { entry.expiresAt = Date.now() + HOOK_APPROVAL_WAIT_MS; });
    return entry;
  }

  close() {
    clearInterval(this.timer);
    this.approvals.clear();
  }

  private expire() {
    const now = Date.now();
    for (const [key, approval] of this.approvals) {
      if (approval.expiresAt !== undefined && approval.expiresAt <= now) this.approvals.delete(key);
    }
  }
}
