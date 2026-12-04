import type { CommandReview } from './approval-context.js';
import { attachCommandArbitration } from './proxy-command-arbitration.js';
import type { ProxyConnection } from './proxy-transport.js';

type Approval = { id: string; threadId: string; view: CommandReview; status: 'pending' | 'submitting' };
type Entry = { approval: Approval; decide: (id: string, decision: unknown, hash: string) => string; delivered: boolean };

/** Supplies proxied command requests to the existing managed Telegram renderer. */
export class ProxyTelegramSessions {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();

  attach(connection: ProxyConnection): void {
    const ids = new Set<string>();
    const arbitration = attachCommandArbitration(connection, {
      publish: ({ id, view }) => {
        ids.add(id);
        this.entries.set(id, { approval: { id, threadId: view.threadId, view, status: 'pending' }, decide: arbitration.decide, delivered: false });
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
    const onClose = connection.onClose;
    connection.onClose = () => {
      onClose?.();
      for (const id of ids) this.entries.delete(id);
      ids.clear();
      this.changed();
    };
  }

  snapshot() {
    return { threads: [], approvals: [...this.entries.values()].map(({ approval }) => ({ ...approval, view: structuredClone(approval.view) })), inputs: [] };
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  telegramDelivery(id: string, delivered: boolean): void { const entry = this.entries.get(id); if (entry) entry.delivered = delivered; }
  decideTelegram(threadId: string, id: string, decision: string, contextHash: string): string {
    const entry = this.entries.get(id);
    if (!entry || !entry.delivered || entry.approval.status !== 'pending' || entry.approval.threadId !== threadId) return 'not_found';
    if (!['accept', 'decline', 'cancel'].includes(decision)) return 'invalid';
    return entry.decide(id, decision, contextHash);
  }
  permissionTelegram(): string { return 'not_found'; }
  answerTelegram(): string { return 'not_found'; }
  private changed(): void { for (const listener of this.listeners) { try { listener(); } catch { /* isolate consumers */ } } }
}
