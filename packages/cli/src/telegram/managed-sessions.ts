import type { ManagedTelegramSessions } from './managed-codex.js';

/** Route each opaque request ID to exactly one provider. Ambiguous IDs fail closed. */
export function mergeManagedSessions(...sources: ManagedTelegramSessions[]): ManagedTelegramSessions {
  const owner = (id: string) => {
    const matches = sources.filter(source => {
      const snapshot = source.snapshot();
      return snapshot.approvals.some(item => item.id === id) || snapshot.inputs.some(item => item.id === id);
    });
    return matches.length === 1 ? matches[0] : undefined;
  };
  return {
    snapshot: () => {
      const snapshots = sources.map(source => source.snapshot());
      const counts = new Map<string, number>();
      for (const snapshot of snapshots) for (const item of [...snapshot.approvals, ...snapshot.inputs]) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
      return {
        threads: snapshots.flatMap(snapshot => snapshot.threads),
        approvals: snapshots.flatMap(snapshot => snapshot.approvals.filter(item => counts.get(item.id) === 1)),
        inputs: snapshots.flatMap(snapshot => snapshot.inputs.filter(item => counts.get(item.id) === 1)),
      };
    },
    subscribe: listener => {
      const unsubscribe = sources.map(source => source.subscribe(listener));
      return () => unsubscribe.forEach(fn => fn());
    },
    telegramDelivery: (id, delivered) => owner(id)?.telegramDelivery(id, delivered),
    decideTelegram: (thread, id, decision, hash) => owner(id)?.decideTelegram(thread, id, decision, hash) ?? 'not_found',
    permissionTelegram: (thread, id, decision, selection, hash, scope) => owner(id)?.permissionTelegram(thread, id, decision, selection, hash, scope) ?? 'not_found',
    answerTelegram: (thread, id, answers, hash) => owner(id)?.answerTelegram(thread, id, answers, hash) ?? 'not_found',
  };
}
