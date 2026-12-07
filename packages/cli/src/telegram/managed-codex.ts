import { createHash } from 'node:crypto';
import { GrammyError, type Bot } from 'grammy';
import type { SharedSessions } from '../codex/shared-sessions.js';
import { botApiSignal, retryableTelegramError, telegramFailure } from './poll.js';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type Entry = { id: string; threadId: string; kind: 'command' | 'file' | 'permission' | 'input' | 'secret'; hash: string; messageId?: number; sending: boolean; confirmId?: number; selection?: string[] };

export type ManagedTelegramSessions = Pick<SharedSessions, 'snapshot' | 'subscribe' | 'telegramDelivery' | 'decideTelegram' | 'permissionTelegram' | 'answerTelegram'>;

/** Uses only complete, bounded presentations. Delivery becomes a channel only after send succeeds. */
export function installManagedCodexTelegram(bot: Bot, chatId: number, sessions: ManagedTelegramSessions, report: (message: string) => void = console.warn) {
  const entries = new Map<string, Entry>();
  const retries = new Map<string, ReturnType<typeof setTimeout>>();
  const retryAttempts = new Map<string, number>();
  const abort = new AbortController();
  let available = false;
  let disposed = false;

  function sync() {
    if (disposed) return;
    const snapshot = sessions.snapshot();
    const pending = new Set<string>();
    for (const approval of snapshot.approvals) {
      if (approval.status !== 'pending') continue;
      const view = approval.view;
      const hash = digest(view);
      if (view.kind === 'permission') {
        const lines = view.choices.map((choice, i) => `${i + 1}. ${choice.kind === 'network' ? 'Network access' : `${choice.kind === 'read' ? 'Read' : 'Write'}: ${choice.path}`}`);
        const text = `AgentMast · Codex permission request\nDirectory: ${view.cwd ?? '(unavailable)'}${view.environmentId ? `\nEnvironment: ${view.environmentId}` : ''}${view.reason ? `\nReason: ${view.reason}` : ''}\n\n${view.contextComplete ? lines.join('\n') : 'Permission details are incomplete; granting is unavailable.'}\n\n${view.contextComplete ? `Reply with selected numbers separated by commas. A confirmation will show the selection${view.sessionAvailable ? ' and let you choose this turn or this session' : ' for this turn'}.` : 'Use the authenticated webpage for details.'}`;
        if (text.length > 3500 || !view.available.includes('decline')) continue;
        pending.add(approval.id);
        publish({ id: approval.id, threadId: approval.threadId, kind: 'permission', hash, sending: false }, text,
          [{ text: 'Deny all', callback_data: `mc:${approval.id}:decline` }]);
        continue;
      }
      const baseText = view.kind === 'command'
        ? `AgentMast · Codex command approval\n\nDirectory: ${view.cwd ?? '(unavailable)'}${view.environmentId ? `\nEnvironment: ${view.environmentId}` : ''}\nCommand: ${view.command ?? '(unavailable)'}${view.reason ? `\nReason: ${view.reason}` : ''}${view.network ? `\nNetwork: ${view.network.protocol} · ${view.network.host}` : ''}`
        : `AgentMast · Codex file change approval${view.reason ? `\nReason: ${view.reason}` : ''}\n\n${view.changes.map(change => `${change.movePath ? 'move' : change.operation}: ${change.path}${change.movePath ? ` → ${change.movePath}` : ''}\n${change.diff}`).join('\n')}`;
      const prefixText = view.kind === 'command' && view.execPolicyPrefix && view.contextComplete
        ? `\n\nPersistent Codex rule: allow future commands beginning with this exact prefix, across sessions until removed:\n${JSON.stringify(view.execPolicyPrefix)}` : '';
      const showPrefix = !!prefixText && baseText.length + prefixText.length <= 3500;
      const sessionText = view.kind === 'command' && view.contextComplete && view.available.includes('acceptForSession')
        ? view.network ? '\n\nSession approval allows this host for this conversation.' : '\n\nSession approval allows this command for this session.' : '';
      const text = (showPrefix ? baseText + prefixText : baseText) + sessionText;
      const choices = view.available.filter(choice => (choice !== 'acceptForSession' || view.kind === 'command') && (!['accept', 'acceptForSession'].includes(choice) || view.contextComplete));
      if (text.length > 3500 || !choices.length) continue;
      pending.add(approval.id);
      const buttons = choices.map(choice => ({ text: choice === 'accept' ? 'Allow once' : choice === 'acceptForSession' ? (view.kind === 'command' && view.network ? 'Allow host for session' : 'Allow command for session') : choice === 'decline' ? 'Deny' : 'Cancel', callback_data: `mc:${approval.id}:${choice}` }));
      if (showPrefix) buttons.splice(Math.max(0, choices.indexOf('accept') + 1), 0, { text: 'Allow similar persistently', callback_data: `mc:${approval.id}:prefix` });
      publish({ id: approval.id, threadId: approval.threadId, kind: view.kind, hash, sending: false }, text, buttons);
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
    for (const [id, timer] of retries) if (!pending.has(id)) { clearTimeout(timer); retries.delete(id); retryAttempts.delete(id); }
    for (const id of retryAttempts.keys()) if (!pending.has(id)) retryAttempts.delete(id);
    for (const [id, entry] of entries) if (!pending.has(id)) {
      entries.delete(id);
      sessions.telegramDelivery(id, false);
      if (entry.messageId !== undefined) void bot.api.editMessageText(chatId, entry.messageId, 'AgentMast · This request is no longer pending.', {}, botApiSignal(abort.signal)).catch(() => {});
      if (entry.confirmId !== undefined) void bot.api.editMessageText(chatId, entry.confirmId, 'AgentMast · This request is no longer pending.', {}, botApiSignal(abort.signal)).catch(() => {});
    }
  }

  function publish(entry: Entry, text: string, buttons?: Array<{ text: string; callback_data: string }>) {
    const old = entries.get(entry.id);
    if (retries.has(entry.id)) return;
    if (old && old.hash === entry.hash && old.kind === entry.kind) return;
    if (old) {
      entries.delete(entry.id);
      sessions.telegramDelivery(entry.id, false);
      if (old.messageId !== undefined) void bot.api.editMessageText(chatId, old.messageId, 'AgentMast · This request has changed.', {}, botApiSignal(abort.signal)).catch(() => {});
      if (old.confirmId !== undefined) void bot.api.editMessageText(chatId, old.confirmId, 'AgentMast · This request has changed.', {}, botApiSignal(abort.signal)).catch(() => {});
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
      retryAttempts.delete(entry.id);
      if (entry.kind !== 'secret') sessions.telegramDelivery(entry.id, available);
    }).catch(error => {
      entry.sending = false;
      if (entries.get(entry.id) === entry) {
        entries.delete(entry.id);
        sessions.telegramDelivery(entry.id, false);
        if (!disposed && retryableTelegramError(error)) {
          const attempts = retryAttempts.get(entry.id) ?? 0;
          if (attempts < 2) {
            retryAttempts.set(entry.id, attempts + 1);
            const delay = error instanceof GrammyError && error.parameters.retry_after ? error.parameters.retry_after * 1000 : 1000 * (attempts + 1);
            const timer = setTimeout(() => { retries.delete(entry.id); sync(); }, delay);
            timer.unref();
            retries.set(entry.id, timer);
          }
        }
      }
      if (!disposed) report(telegramFailure(error));
    });
  }

  bot.use(async (ctx, next) => {
    const callback = ctx.callbackQuery;
    const match = callback?.data?.match(/^mc:([\w-]+):(accept|acceptForSession|decline|cancel|grant|grantSession|prefix)$/);
    if (match) {
      const entry = entries.get(match[1]);
      const messageId = callback?.message?.message_id;
      const result = entry && available && (entry.kind === 'command' || entry.kind === 'file') && entry.messageId === messageId
        ? sessions.decideTelegram(entry.threadId, entry.id, match[2] === 'prefix' ? 'acceptPrefix' : match[2], entry.hash)
        : entry && available && entry.kind === 'permission' && ((['grant', 'grantSession'].includes(match[2]) && entry.confirmId === messageId && entry.selection) || (match[2] === 'decline' && entry.messageId === messageId))
          ? sessions.permissionTelegram(entry.threadId, entry.id, match[2] === 'grantSession' ? 'grant' : match[2], entry.selection, entry.hash, match[2] === 'grantSession' ? 'session' : 'turn') : 'not_found';
      await ctx.answerCallbackQuery(result === 'submitted' ? 'Submitting decision.' : 'This request is no longer available.');
      return;
    }
    const message = ctx.message;
    const replyId = message?.reply_to_message?.message_id;
    const textEntries = [...entries.values()].filter(value => (value.kind === 'permission' || value.kind === 'input') && value.messageId !== undefined);
    const direct = replyId === undefined && message && 'text' in message && typeof message.text === 'string' && !message.text.startsWith('/');
    if (direct && textEntries.length > 1) {
      await ctx.reply('Multiple requests are pending. Reply directly to the specific message you want to answer.');
      return;
    }
    const fallbackEntry = direct && textEntries.length === 1 ? textEntries[0] : undefined;
    const permission = replyId !== undefined
      ? [...entries.values()].find(value => value.kind === 'permission' && value.messageId === replyId)
      : fallbackEntry?.kind === 'permission' ? fallbackEntry : undefined;
    if (permission && message && 'text' in message && typeof message.text === 'string') {
      const approval = sessions.snapshot().approvals.find(value => value.id === permission.id);
      const parts = message.text.split(',').map(value => value.trim());
      const numbers = parts.map(value => /^\d+$/.test(value) ? Number(value) : 0);
      if (!available || permission.sending || !approval || approval.status !== 'pending' || approval.view.kind !== 'permission' || !approval.view.contextComplete || !approval.view.available.includes('grant') || digest(approval.view) !== permission.hash) {
        await ctx.reply('Reply with distinct permission numbers separated by commas.'); return;
      }
      const choices = approval.view.choices;
      if (!numbers.length || numbers.some(n => !Number.isSafeInteger(n) || n < 1 || n > choices.length) || new Set(numbers).size !== numbers.length) {
        await ctx.reply('Reply with distinct permission numbers separated by commas.'); return;
      }
      const selected = numbers.map(n => choices[n - 1]);
      const text = `Confirm selected permissions:\n\n${selected.map(choice => choice.kind === 'network' ? 'Network access' : `${choice.kind === 'read' ? 'Read' : 'Write'}: ${choice.path}`).join('\n')}\n\n${approval.view.sessionAvailable ? 'Choose whether they apply for this turn or for the rest of this session.' : 'These permissions apply to this turn only.'}`;
      if (text.length > 3500) { await ctx.reply('Selection is too long to confirm here. Use the webpage.'); return; }
      permission.sending = true;
      if (permission.confirmId !== undefined) void bot.api.editMessageText(chatId, permission.confirmId, 'AgentMast · This selection was replaced.', {}, botApiSignal(abort.signal)).catch(() => {});
      permission.confirmId = undefined;
      permission.selection = undefined;
      try {
        const buttons = [{ text: 'Grant for this turn', callback_data: `mc:${permission.id}:grant` }];
        if (approval.view.sessionAvailable) buttons.push({ text: 'Grant for this session', callback_data: `mc:${permission.id}:grantSession` });
        const sent = await ctx.reply(text, { reply_markup: { inline_keyboard: [buttons] } });
        if (entries.get(permission.id) === permission && available) { permission.confirmId = sent.message_id; permission.selection = selected.map(choice => choice.id); }
        else void bot.api.editMessageText(chatId, sent.message_id, 'AgentMast · This request is no longer pending.', {}, botApiSignal(abort.signal)).catch(() => {});
      } catch (error) { if (!disposed) report(telegramFailure(error)); }
      finally { permission.sending = false; }
      return;
    }
    const entry = replyId !== undefined
      ? [...entries.values()].find(value => value.kind === 'input' && value.messageId === replyId)
      : fallbackEntry?.kind === 'input' ? fallbackEntry : undefined;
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
      for (const timer of retries.values()) clearTimeout(timer);
      retries.clear();
      retryAttempts.clear();
      abort.abort();
    },
  };
}
