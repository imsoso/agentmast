import { expect, it, vi } from 'vitest';
import { mergeManagedSessions } from './managed-sessions.js';
import type { ManagedTelegramSessions } from './managed-codex.js';

it('routes only unique IDs and suppresses collisions across providers', () => {
  const source = (id: string) => {
    const decide = vi.fn(() => 'submitted');
    const delivery = vi.fn();
    const instance = { snapshot: () => ({ threads: [], approvals: [{ id }], inputs: [] }), subscribe: () => () => {}, telegramDelivery: delivery, decideTelegram: decide, permissionTelegram: vi.fn(), answerTelegram: vi.fn() } as unknown as ManagedTelegramSessions;
    return { instance, decide, delivery };
  };
  const first = source('first');
  const second = source('second');
  const merged = mergeManagedSessions(first.instance, second.instance);
  expect(merged.snapshot().approvals.map(item => item.id)).toEqual(['first', 'second']);
  merged.telegramDelivery('second', true);
  expect(second.delivery).toHaveBeenCalledWith('second', true);
  expect(merged.decideTelegram('thread', 'first', 'accept', 'hash')).toBe('submitted');
  expect(first.decide).toHaveBeenCalledOnce();
  const duplicate = source('first');
  const ambiguous = mergeManagedSessions(first.instance, duplicate.instance);
  expect(ambiguous.snapshot().approvals).toEqual([]);
  expect(ambiguous.decideTelegram('thread', 'first', 'accept', 'hash')).toBe('not_found');
  ambiguous.telegramDelivery('first', true);
  expect(duplicate.decide).not.toHaveBeenCalled();
  expect(duplicate.delivery).not.toHaveBeenCalled();
});
