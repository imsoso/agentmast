import { randomUUID } from 'node:crypto';
import type { InputQuestion, InputRequest } from '@agentdeck/shared';
import type { Bus } from './bus.js';

/** Holds question text and answers in memory only, for the lifetime of the hook. */
export class InputRequests {
  private pending = new Map<string, { request: InputRequest; resolve: (value?: string[]) => void; timer: NodeJS.Timeout; deliveryTimer?: NodeJS.Timeout; delivered: boolean }>();
  private web = false;
  private telegram = false;
  constructor(private bus: Bus) {}

  list() { return [...this.pending.values()].map(entry => entry.request); }
  get available() { return this.web || this.telegram; }
  setWebAvailable(value: boolean) { this.web = value; this.reconcile(); }
  setTelegramAvailable(value: boolean) { this.telegram = value; this.reconcile(); }
  telegramDelivery(id: string, delivered: boolean) {
    const entry = this.pending.get(id);
    if (!entry) return;
    clearTimeout(entry.deliveryTimer);
    entry.deliveryTimer = undefined;
    entry.delivered = delivered;
    this.reconcile();
  }
  private reconcile() {
    for (const [id, entry] of this.pending) {
      if (this.web || (this.telegram && (entry.delivered || entry.deliveryTimer))) continue;
      this.resolve(id);
    }
  }

  create(sessionId: string, questions: InputQuestion[], timeoutMs: number) {
    const request: InputRequest = { id: randomUUID(), sessionId, origin: 'claude-code', questions, expiresAt: Date.now() + timeoutMs };
    const result = new Promise<string[] | undefined>(resolve => {
      const timer = setTimeout(() => this.resolve(request.id), timeoutMs).unref();
      const entry = { request, resolve, timer, delivered: false, deliveryTimer: undefined as NodeJS.Timeout | undefined };
      if (this.telegram) entry.deliveryTimer = setTimeout(() => this.telegramDelivery(request.id, false), 5000).unref();
      this.pending.set(request.id, entry);
    });
    this.bus.broadcast({ type: 'input_request', request });
    return { request, result };
  }

  resolve(id: string, answers?: unknown): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    if (answers !== undefined && Date.now() >= entry.request.expiresAt) { this.resolve(id); return false; }
    if (answers !== undefined && (!Array.isArray(answers) || answers.length !== entry.request.questions.length
      || answers.some(answer => typeof answer !== 'string' || !answer.trim() || answer.length > 2000))) return false;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    clearTimeout(entry.deliveryTimer);
    entry.resolve(answers as string[] | undefined);
    this.bus.broadcast({ type: 'input_resolved', id, outcome: answers === undefined ? 'native' : 'answered' });
    return true;
  }

  cancelSession(sessionId: string) {
    for (const [id, entry] of this.pending) if (entry.request.sessionId === sessionId) this.resolve(id);
  }

  close() { for (const id of this.pending.keys()) this.resolve(id); }
}

/** Accept only bounded, unambiguous question sets; leave unknown shapes to the native client. */
export function parseQuestions(value: unknown): InputQuestion[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 4) return;
  const questions: InputQuestion[] = [];
  const titles = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    if (Object.keys(raw).some(key => !['question', 'header', 'options', 'multiSelect'].includes(key))) return;
    const { question, header, options, multiSelect } = raw as Record<string, unknown>;
    if (typeof question !== 'string' || !question.trim() || question.length > 2000 || titles.has(question)
      || typeof header !== 'string' || header.length > 200 || !Array.isArray(options) || options.length > 10
      || (multiSelect !== undefined && typeof multiSelect !== 'boolean')) return;
    const parsed: InputQuestion['options'] = [];
    const labels = new Set<string>();
    for (const option of options) {
      if (!option || typeof option !== 'object' || Array.isArray(option)) return;
      if (Object.keys(option).some(key => !['label', 'description'].includes(key))) return;
      const { label, description } = option as Record<string, unknown>;
      if (typeof label !== 'string' || !label.trim() || label.length > 200 || labels.has(label)
        || typeof description !== 'string' || description.length > 1000) return;
      labels.add(label);
      parsed.push({ label, description });
    }
    titles.add(question);
    questions.push({ question, header, options: parsed, multiSelect: multiSelect === true });
  }
  return questions;
}
