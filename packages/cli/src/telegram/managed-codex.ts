import { createHash } from 'node:crypto';
import type { Bot } from 'grammy';
import type { SharedSessions } from '../codex/shared-sessions.js';
import { botApiSignal, telegramFailure } from './poll.js';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Entry = { id: string; threadId: string; kind: 'command' | 'file' | 'input' | 'secret'; hash: string; messageId?: number; sending: boolean };

/** Uses only complete, bounded presentations. Delivery becomes a channel only after send succeeds. */
export function installManagedCodexTelegram(bot: Bot, chatId: number, sessions: SharedSessions, report: (message: string) => void = console.warn) {
  const entries = new Map<string, Entry>();
  const abort = new AbortController();
  let available = false;
  let disposed = false;

  function sync() {
    if (disposed) return;
    const snapshot = sessions.snapshot();
    const pending = new Set<string>();
    for (const approval of snapshot.approvals) {
      if (approval.status !== 'pending' || approval.view.kind === 'permission') continue;
      const view = approval.view;
      const hash = digest(view);
      const text = view.kind === 'command'
        ? `AgentMast · Codex command approval\n\nDirectory: ${view.cwd ?? '(unavailable)'}\nCommand: ${view.command ?? '(unavailable)'}${view.reason ? `\nReason: ${view.reason}` : ''}${view.network ? `\nNetwork: ${view.network.protocol} · ${view.network.host}` : ''}`
        : `AgentMast · Codex file update approval${view.reason ? `\nReason: ${view.reason}` : ''}\n\n${view.changes.map(change => `${change.operation}: ${change.path}\n${change.diff}`).join('\n')}`;
      const choices = view.available.filter(choice => choice !== 'acceptForSession' && (choice !== 'accept' || view.contextComplete));
      if (text.length > 3500 || !choices.length) continue;
      pending.add(approval.id);
      publish({ id: approval.id, threadId: approval.threadId, kind: view.kind, hash, sending: false }, text,
        choices.map(choice => ({ text: choice === 'accept' ? 'Allow once' : choice === 'decline' ? 'Deny' : 'Cancel', callback_data: `mc:${approval.id}:${choice}` })));
    }
    for (const input of snapshot.inputs) {
      if (input.status !== 'pending') continue;
      const secret = input.questions.some(question => question.isSecret);
      const text = secret ? 'AgentMast · Codex has a sensitive question. Answer it in the authenticated webpage.' :
        `AgentMast · Codex needs input\n\n${input.questions.map((q, i) => `${i + 1}. ${q.header}\n${q.question}${q.options ? `\n${q.options.map(o => `• ${o.label}${o.description ? ` — ${o.description}` : ''}`).join('\n')}` : ''}`).join('\n\n')}\n\nReply with one answer per line, in question order. Use an exact option label where required.`;
      if (text.length > 3500) continue;
      pending.add(input.id);
      publish({ id: input.id, threadId: input.threadId, kind: secret ? 'secret' : 'input', hash: digest(input.questions), sending: false }, text);
    }
    for (const [id, entry] of entries) if (!pending.has(id)) {
      entries.delete(id);
      sessions.telegramDelivery(id, false);
      if (entry.messageId !== undefined) void bot.api.editMessageText(chatId, entry.messageId, 'AgentMast · This request is no longer pending.', {}, botApiSignal(abort.signal)).catch(() => {});
    }
  }

  function publish(entry: Entry, text: string, buttons?: Array<{ text: string; callback_data: string }>) {
    const old = entries.get(entry.id);
    if (old && old.hash === entry.hash && old.kind === entry.kind) return;
    if (old) {
      entries.delete(entry.id);
      sessions.telegramDelivery(entry.id, false);
      if (old.messageId !== undefined) void bot.api.editMessageText(chatId, old.messageId, 'AgentMast · This request has changed.', {}, botApiSignal(abort.signal)).catch(() => {});
    }
    entries.set(entry.id, entry);
    entry.sending = true;
    void bot.api.sendMessage(chatId, text, buttons ? { reply_markup: { inline_keyboard: [buttons] } } : {}, botApiSignal(abort.signal)).then(sent => {
      entry.sending = false;
      if (disposed || entries.get(entry.id) !== entry) {
        if (!disposed) void bot.api.editMessageText(chatId, sent.message_id, 'AgentMast · This request is no longer pending.', {}, botApiSignal(abort.signal)).catch(() => {});
        return;
      }
      entry.messageId = sent.message_id;
      if (entry.kind !== 'secret') sessions.telegramDelivery(entry.id, available);
    }).catch(error => {
      entry.sending = false;
      if (entries.get(entry.id) === entry) { entries.delete(entry.id); sessions.telegramDelivery(entry.id, false); }
      if (!disposed) report(telegramFailure(error));
    });
  }

  bot.use(async (ctx, next) => {
    const callback = ctx.callbackQuery;
    const match = callback?.data?.match(/^mc:([\w-]+):(accept|decline|cancel)$/);
    if (match) {
      const entry = entries.get(match[1]);
      const result = entry && available && (entry.kind === 'command' || entry.kind === 'file') && entry.messageId === callback?.message?.message_id
        ? sessions.decideTelegram(entry.threadId, entry.id, match[2], entry.hash) : 'not_found';
      await ctx.answerCallbackQuery(result === 'submitted' ? 'Submitting decision.' : 'This request is no longer available.');
      return;
    }
    const message = ctx.message;
    const replyId = message?.reply_to_message?.message_id;
    const entry = replyId === undefined ? undefined : [...entries.values()].find(value => value.kind === 'input' && value.messageId === replyId);
    if (entry && message && 'text' in message && typeof message.text === 'string') {
      const input = sessions.snapshot().inputs.find(value => value.id === entry.id);
      const lines = message.text.split(/\r?\n/).map(line => line.trim());
      if (!available || !input || input.questions.length !== lines.length) { await ctx.reply('Reply with one answer per question.'); return; }
      const answers = Object.fromEntries(input.questions.map((q, i) => [q.id, lines[i]]));
      const result = sessions.answerTelegram(entry.threadId, entry.id, answers, entry.hash);
      await ctx.reply(result === 'submitted' ? 'Submitting answer.' : result === 'invalid' ? 'Check the answers and option labels.' : 'This question is no longer available.');
      return;
    }
    await next();
  });
  const unsubscribe = sessions.subscribe(sync);
  sync();
  return {
    setAvailable(value: boolean) {
      available = value;
      for (const entry of entries.values()) if (entry.messageId !== undefined && entry.kind !== 'secret') sessions.telegramDelivery(entry.id, value);
      if (value) sync();
    },
    dispose() {
      disposed = true;
      unsubscribe();
      for (const entry of entries.values()) sessions.telegramDelivery(entry.id, false);
      entries.clear();
      abort.abort();
    },
  };
}
