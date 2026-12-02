import type { Bus } from './bus.js';

const WEB_RECONNECT_MS = 3000;
const TELEGRAM_DELIVERY_MS = 5000;

export class ApprovalRouting {
  private web = false;
  private telegram = false;
  private reconnectUntil = 0;
  private requests = new Map<string, { deadline: number; delivery: 'pending' | 'delivered' | 'failed' }>();
  private timer?: NodeJS.Timeout;
  private queued = false;
  private closed = false;

  constructor(private bus: Bus) {}

  get available() { return this.web || this.telegram; }

  setWebAvailable(available: boolean) {
    if (this.web === available) return;
    this.web = available;
    this.reconnectUntil = available ? 0 : Date.now() + WEB_RECONNECT_MS;
    this.schedule();
  }

  setTelegramAvailable(available: boolean) {
    if (this.telegram === available) return;
    this.telegram = available;
    this.schedule();
  }

  track(id: string) {
    this.requests.set(id, { deadline: Date.now() + TELEGRAM_DELIVERY_MS, delivery: 'pending' });
    this.schedule();
  }

  forget(id: string) {
    if (this.requests.delete(id)) this.schedule();
  }

  telegramDelivery(id: string, delivered: boolean) {
    const request = this.requests.get(id);
    if (!request || request.delivery === 'delivered') return;
    request.delivery = delivered ? 'delivered' : 'failed';
    this.schedule();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.requests.clear();
  }

  private schedule() {
    if (this.queued || this.closed) return;
    this.queued = true;
    // Finish publishing approval_created before resolving a failed delivery.
    queueMicrotask(() => {
      this.queued = false;
      if (!this.closed) this.reconcile();
    });
  }

  private reconcile() {
    clearTimeout(this.timer);
    if (this.web || !this.requests.size) return;

    const now = Date.now();
    let next = this.reconnectUntil > now ? this.reconnectUntil : Infinity;
    if (next === Infinity) {
      for (const [id, request] of this.requests) {
        if (this.telegram && request.delivery === 'delivered') continue;
        if (this.telegram && request.delivery === 'pending' && request.deadline > now) {
          next = Math.min(next, request.deadline);
          continue;
        }
        this.requests.delete(id);
        this.bus.decide({ approvalId: id, action: 'defer', by: 'unavailable' });
      }
    }
    if (Number.isFinite(next)) this.timer = setTimeout(() => this.reconcile(), next - now).unref();
  }
}
