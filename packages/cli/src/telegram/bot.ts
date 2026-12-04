import { GrammyError, type Bot } from 'grammy';
import { MAX_APPROVAL_REPLY_LENGTH, type ApprovalRequest, type Decision } from '@agentdeck/shared';
import type { Bus } from '../daemon/bus.js';
import type { InputRequests } from '../daemon/input-requests.js';
import type { InputRequest } from '@agentdeck/shared';
import type { ApprovalRouting } from '../daemon/approval-routing.js';
import type { TelegramConfig } from './config.js';
import { botApiSignal, createTelegramBot, pollTelegram, retryableTelegramError, telegramFailure } from './poll.js';
import { approvalPresentationHash, approvalText, MESSAGE_BUDGET, renderApprovals, type TelegramApproval } from './render.js';
import { installTelegramInputNotices } from './input-notices.js';
import { installManagedCodexTelegram, type ManagedTelegramSessions } from './managed-codex.js';

type Group = {
  sessionId: string;
  header: string;
  createdAt: number;
  items: TelegramApproval[];
  revision: number;
  busy: boolean;
  messageId?: number;
  retry?: ReturnType<typeof setTimeout>;
  backoff: number;
  warned: boolean;
};

export function installTelegramApprovals(
  bot: Bot,
  config: TelegramConfig,
  bus: Bus,
  report: (message: string) => void = console.warn,
  onDelivery?: (id: string, delivered: boolean) => void,
  inputs?: InputRequests,
  managed?: ManagedTelegramSessions,
  registerManagedAvailability?: (set: (value: boolean) => void) => void,
) {
  const { chatId, userId } = config;
  const active = new Map<string, Group>();
  const groups = new Set<Group>();
  const pending = new Map<string, { item: TelegramApproval; group: Group }>();
  const replies = new Map<number, string>();
  const delivery = new AbortController();
  const disposeInputNotices = installTelegramInputNotices(bot, chatId, bus, report, inputs);
  const questionMessages = new Map<string, number>();
  const questionRequests = new Map<string, InputRequest>();

  async function inputCreated(request: InputRequest) {
    const lines = request.questions.map((question, index) => `${index + 1}. ${question.question}\n${question.options.map(option => `• ${option.label}${option.description ? ` — ${option.description}` : ''}`).join('\n')}`);
    const text = `AgentMast · Claude Code needs input\n\n${lines.join('\n\n')}\n\nReply to this message with one answer per line, in question order. For multiple selections, separate choices with commas.`;
    if (text.length > MESSAGE_BUDGET) { inputs?.telegramDelivery(request.id, false); return; }
    questionRequests.set(request.id, request);
    try {
      const sent = await bot.api.sendMessage(chatId, text, { reply_markup: { inline_keyboard: [[{ text: 'Use Claude Code', callback_data: `i:${request.id}:native` }]] } }, botApiSignal(delivery.signal));
      if (!questionRequests.has(request.id)) {
        await bot.api.editMessageText(chatId, sent.message_id, 'AgentMast · This question is no longer pending.', {}, botApiSignal(delivery.signal));
        return;
      }
      questionMessages.set(request.id, sent.message_id);
      inputs?.telegramDelivery(request.id, true);
    } catch (error) {
      questionRequests.delete(request.id);
      inputs?.telegramDelivery(request.id, false);
      if (!delivery.signal.aborted) report(telegramFailure(error));
    }
  }

  function inputResolved(id: string) {
    questionRequests.delete(id);
    const messageId = questionMessages.get(id);
    questionMessages.delete(id);
    if (messageId !== undefined) void bot.api.editMessageText(chatId, messageId, 'AgentMast · This question is no longer pending.', {}, botApiSignal(delivery.signal)).catch(() => {});
  }

  function forget(group: Group) {
    groups.delete(group);
    if (active.get(group.sessionId) === group) active.delete(group.sessionId);
  }

  async function publish(group: Group) {
    if (delivery.signal.aborted || group.busy || group.retry) return;
    group.busy = true;
    const version = group.revision;
    const actionable = group.items.filter(item => item.actionable && !item.decision);
    const { text, ...options } = renderApprovals(group.header, group.items);
    try {
      if (group.messageId === undefined) {
        const sent = await bot.api.sendMessage(chatId, text, options, botApiSignal(delivery.signal));
        group.messageId = sent.message_id;
      } else {
        await bot.api.editMessageText(chatId, group.messageId, text, options, botApiSignal(delivery.signal));
      }
      group.backoff = 1000;
      group.warned = false;
    } catch (error) {
      if (delivery.signal.aborted) return;
      if (error instanceof GrammyError && error.error_code === 400 && error.description.includes('message is not modified')) {
        // The previous delivery already reached Telegram.
      } else {
        for (const { request } of actionable) onDelivery?.(request.id, false);
        if (!group.warned) report(telegramFailure(error));
        group.warned = true;
        if (retryableTelegramError(error) && Date.now() < group.items.at(-1)!.request.expiresAt + 120_000) {
          const wait = error instanceof GrammyError && error.parameters.retry_after
            ? error.parameters.retry_after * 1000 : group.backoff;
          group.backoff = Math.min(15_000, group.backoff * 2);
          group.retry = setTimeout(() => {
            group.retry = undefined;
            void publish(group);
          }, wait);
          group.retry.unref();
        } else {
          forget(group);
        }
        return;
      }
    } finally {
      group.busy = false;
    }
    for (const { request } of actionable) onDelivery?.(request.id, true);
    if (group.revision !== version) void publish(group);
    else if (group.items.every(item => item.decision)) forget(group);
  }

  function created(request: ApprovalRequest) {
    if (pending.has(request.id) || request.expiresAt <= Date.now()) return;
    if (request.risk === 'low') {
      onDelivery?.(request.id, false);
      return;
    }
    const session = bus.snapshot().sessions.find(item => item.id === request.sessionId);
    const title = session?.title ?? request.sessionId;
    const fullHeader = `AgentMast · ${title}${session?.cwd ? `\n${session.cwd}` : ''}`;
    const fullText = approvalText(request);
    const actionable = fullText !== undefined && /^[\w-]+$/.test(request.id) && Buffer.byteLength(`a:${request.id}:approve`) <= 64
      && fullHeader.length + fullText.length + 100 <= MESSAGE_BUDGET;
    const header = actionable ? fullHeader : `AgentMast · ${title.slice(0, 120)}`;
    const item: TelegramApproval = {
      request,
      fullText: actionable ? fullText : '',
      ...(actionable ? { presentationHash: approvalPresentationHash(request, fullText) } : {}),
      actionable,
    };
    let group = active.get(request.sessionId);
    if (!group || group.header !== header || request.createdAt - group.createdAt > 10_000 || group.items.every(entry => entry.decision)
      || renderApprovals(group.header, [...group.items, item]).text.length + (group.items.length + 1) * 80 > MESSAGE_BUDGET) {
      group = { sessionId: request.sessionId, header, createdAt: request.createdAt, items: [], revision: 0, busy: false, backoff: 1000, warned: false };
      active.set(request.sessionId, group);
      groups.add(group);
    }
    group.items.push(item);
    pending.set(request.id, { item, group });
    if (!actionable) onDelivery?.(request.id, false);
    group.revision++;
    void publish(group);
  }

  function resolved(decision: Decision) {
    const target = pending.get(decision.approvalId);
    if (!target) return;
    pending.delete(decision.approvalId);
    for (const [messageId, approvalId] of replies) if (approvalId === decision.approvalId) replies.delete(messageId);
    const { item, group } = target;
    item.decision = decision;
    group.revision++;
    if (groups.has(group)) void publish(group);
  }

  bot.use(async (ctx, next) => {
    if (ctx.chat?.type === 'private' && ctx.chat.id === chatId && ctx.from?.id === userId && !ctx.from.is_bot) await next();
    else report('Ignored an update from an unpaired Telegram chat.');
  });

  const managedTelegram = managed ? installManagedCodexTelegram(bot, chatId, managed, report) : undefined;
  if (managedTelegram) registerManagedAvailability?.(value => managedTelegram.setAvailable(value));

  bot.command('start', async ctx => {
    if (!ctx.match.trim()) await ctx.reply('AgentMast is paired to this chat. New approval requests will appear here.');
  });
  bot.callbackQuery(/^i:([\w-]+):native$/, async ctx => {
    const id = ctx.match[1];
    const messageId = questionMessages.get(id);
    if (messageId === undefined || messageId !== ctx.callbackQuery.message?.message_id || !questionRequests.has(id)) {
      await ctx.answerCallbackQuery('This question is no longer available here.');
      return;
    }
    const applied = inputs?.resolve(id);
    await ctx.answerCallbackQuery(applied ? 'Continue in Claude Code.' : 'This question is no longer pending.');
  });
  bot.callbackQuery(/^a:([\w-]+):(approve|reject|reply|defer|s[0-7])$/, async ctx => {
    const [, approvalId, action] = ctx.match;
    const target = pending.get(approvalId);
    const request = bus.getApproval(approvalId);
    const rendered = request ? approvalText(request) : undefined;
    if (!target?.item.actionable || !target.item.presentationHash || !request || rendered === undefined
      || approvalPresentationHash(request, rendered) !== target.item.presentationHash || request.expiresAt <= Date.now()
      || ctx.callbackQuery.message?.message_id !== target.group.messageId || target.group.messageId === undefined) {
      await ctx.answerCallbackQuery('This approval is no longer available here.');
      return;
    }

    if (action === 'reply') {
      const alreadyPrompted = [...replies.values()].includes(approvalId);
      await ctx.answerCallbackQuery(alreadyPrompted ? 'Reply to the existing AgentMast prompt.' : 'Send a reply to AgentMast.');
      if (!alreadyPrompted) {
        const prompt = await ctx.reply('Reply with feedback. This will decline the current request and send your reason to the agent.', {
          reply_markup: { force_reply: true, input_field_placeholder: 'Tell the agent what to change' },
          reply_parameters: { message_id: target.group.messageId, allow_sending_without_reply: true },
        });
        if (pending.has(approvalId)) replies.set(prompt.message_id, approvalId);
      }
    } else {
      const suggestion = action.startsWith('s') ? request.permissionSuggestions?.[Number(action.slice(1))] : undefined;
      if (action.startsWith('s') && !suggestion) { await ctx.answerCallbackQuery('This approval is no longer available here.'); return; }
      const decision = action === 'approve' || suggestion ? 'approve' : action === 'defer' ? 'defer' : 'reject';
      const applied = bus.decide({ approvalId, action: decision, by: 'telegram', ...(suggestion ? { suggestionId:suggestion.id } : {}) });
      await ctx.answerCallbackQuery(applied ? (decision === 'approve' ? 'Approved' : decision === 'defer' ? 'Continue in the original client.' : 'Rejected') : 'This approval is no longer pending.');
    }
  });

  bot.on('message:text', async ctx => {
    const replyTo = ctx.message.reply_to_message?.message_id;
    const questionId = replyTo === undefined ? undefined : [...questionMessages].find(([, messageId]) => messageId === replyTo)?.[0];
    if (questionId) {
      const request = questionRequests.get(questionId);
      const answers = ctx.message.text.split(/\r?\n/).map(line => line.trim());
      if (!request || answers.length !== request.questions.length || answers.some(answer => !answer || answer.length > 2000)) {
        await ctx.reply('Reply with one non-empty answer per question, one answer per line.');
        return;
      }
      const applied = inputs?.resolve(questionId, answers);
      await ctx.reply(applied ? 'Answer sent.' : 'This question is no longer pending.');
      return;
    }
    const approvalId = replyTo === undefined ? undefined : replies.get(replyTo);
    if (!approvalId) return;
    const target = pending.get(approvalId);
    const request = bus.getApproval(approvalId);
    const rendered = request ? approvalText(request) : undefined;
    if (!target?.item.actionable || !target.item.presentationHash || !request || rendered === undefined
      || approvalPresentationHash(request, rendered) !== target.item.presentationHash) {
      await ctx.reply('This approval is no longer pending.');
      return;
    }
    const raw = ctx.message.text;
    if (!raw.trim() || raw.length > MAX_APPROVAL_REPLY_LENGTH) {
      await ctx.reply(`Enter feedback of up to ${MAX_APPROVAL_REPLY_LENGTH} characters.`);
      return;
    }
    const applied = bus.decide({ approvalId, action: 'reply', text: raw.trim(), by: 'telegram' });
    await ctx.reply(applied ? 'Reply sent.' : 'This approval is no longer pending.');
  });

  const unsubscribe = bus.subscribe(msg => {
    if (msg.type === 'input_request' && inputs) void inputCreated(msg.request);
    if (msg.type === 'input_resolved') inputResolved(msg.id);
    if (msg.type === 'approval_created') created(msg.approval);
    if (msg.type === 'approval_resolved') resolved(msg.decision);
  });
  for (const approval of bus.snapshot().approvals) created(approval);
  for (const request of inputs?.list() ?? []) void inputCreated(request);

  return () => {
    delivery.abort();
    managedTelegram?.dispose();
    disposeInputNotices();
    unsubscribe();
    for (const group of groups) clearTimeout(group.retry);
  };
}

export async function runTelegram(config: TelegramConfig, bus: Bus, routing: ApprovalRouting, inputs: InputRequests, managed: ManagedTelegramSessions) {
  const bot = createTelegramBot(config.token);
  const controller = new AbortController();
  let setManagedAvailable = (_value: boolean) => {};
  const dispose = installTelegramApprovals(bot, config, bus, console.warn, (id, delivered) => routing.telegramDelivery(id, delivered), inputs, managed, set => { setManagedAvailable = set; });
  try {
    await pollTelegram(bot, ['message', 'callback_query'], controller.signal, console.warn, available => { routing.setTelegramAvailable(available); inputs.setTelegramAvailable(available); setManagedAvailable(available); });
  } finally {
    routing.setTelegramAvailable(false);
    inputs.setTelegramAvailable(false);
    setManagedAvailable(false);
    controller.abort();
    dispose();
  }
}
