import { GrammyError, type Bot } from 'grammy';
import { MAX_APPROVAL_REPLY_LENGTH, type ApprovalRequest, type Decision } from '@agentdeck/shared';
import type { Bus } from '../daemon/bus.js';
import type { ApprovalRouting } from '../daemon/approval-routing.js';
import type { TelegramConfig } from './config.js';
import { botApiSignal, createTelegramBot, pollTelegram, retryableTelegramError, telegramFailure } from './poll.js';
import { approvalText, MESSAGE_BUDGET, renderApprovals, type TelegramApproval } from './render.js';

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
) {
  const { chatId, userId } = config;
  const active = new Map<string, Group>();
  const groups = new Set<Group>();
  const pending = new Map<string, { item: TelegramApproval; group: Group }>();
  const replies = new Map<number, string>();
  const delivery = new AbortController();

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
    const item: TelegramApproval = { request, fullText: fullText ?? '', actionable };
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

  bot.command('start', async ctx => {
    if (!ctx.match.trim()) await ctx.reply('AgentMast is paired to this chat. New approval requests will appear here.');
  });
  bot.callbackQuery(/^a:([\w-]+):(approve|reject|reply)$/, async ctx => {
    const [, approvalId, action] = ctx.match;
    const target = pending.get(approvalId);
    const request = bus.getApproval(approvalId);
    if (!target?.item.actionable || !request || request.expiresAt <= Date.now()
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
      const applied = bus.decide({ approvalId, action: action === 'approve' ? 'approve' : 'reject', by: 'telegram' });
      await ctx.answerCallbackQuery(applied ? (action === 'approve' ? 'Approved' : 'Rejected') : 'This approval is no longer pending.');
    }
  });

  bot.on('message:text', async ctx => {
    const replyTo = ctx.message.reply_to_message?.message_id;
    const approvalId = replyTo === undefined ? undefined : replies.get(replyTo);
    if (!approvalId) return;
    const raw = ctx.message.text;
    if (!raw.trim() || raw.length > MAX_APPROVAL_REPLY_LENGTH) {
      await ctx.reply(`Enter feedback of up to ${MAX_APPROVAL_REPLY_LENGTH} characters.`);
      return;
    }
    const applied = bus.decide({ approvalId, action: 'reply', text: raw.trim(), by: 'telegram' });
    await ctx.reply(applied ? 'Reply sent.' : 'This approval is no longer pending.');
  });

  const unsubscribe = bus.subscribe(msg => {
    if (msg.type === 'approval_created') created(msg.approval);
    if (msg.type === 'approval_resolved') resolved(msg.decision);
  });
  for (const approval of bus.snapshot().approvals) created(approval);

  return () => {
    delivery.abort();
    unsubscribe();
    for (const group of groups) clearTimeout(group.retry);
  };
}

export async function runTelegram(config: TelegramConfig, bus: Bus, routing: ApprovalRouting) {
  const bot = createTelegramBot(config.token);
  const controller = new AbortController();
  const dispose = installTelegramApprovals(bot, config, bus, console.warn, (id, delivered) => routing.telegramDelivery(id, delivered));
  try {
    await pollTelegram(bot, ['message', 'callback_query'], controller.signal, console.warn, available => routing.setTelegramAvailable(available));
  } finally {
    routing.setTelegramAvailable(false);
    controller.abort();
    dispose();
  }
}
