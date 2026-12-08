import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import type { Bot } from 'grammy';
import { loadTelegramConfig, saveTelegramConfig, validBotToken, type TelegramConfig } from './config.js';
import { botApiSignal, createTelegramBot, pollTelegram, telegramFailure } from './poll.js';

const PAIRING_DURATION_MS = 300_000;
const MAX_ATTEMPTS = 5;

export function installPairing(
  bot: Bot,
  code: string,
  startsAt: number,
  finish: (chat: Pick<TelegramConfig, 'chatId' | 'userId'> | undefined) => boolean,
) {
  const attempts = new Map<number, number>();
  let completed = false;
  bot.command('start', async ctx => {
    if (completed || ctx.chat.type !== 'private' || !ctx.from || ctx.from.is_bot || !ctx.message
      || ctx.message.date < Math.floor(startsAt / 1000)) return;
    if (Date.now() >= startsAt + PAIRING_DURATION_MS) {
      completed = true;
      finish(undefined);
      return;
    }
    if (!attempts.has(ctx.from.id) && attempts.size >= 1024) return;
    const senderAttempts = attempts.get(ctx.from.id) ?? 0;
    if (senderAttempts >= MAX_ATTEMPTS) return;
    const supplied = ctx.match.trim();
    if (!supplied) {
      await ctx.reply('Send /start followed by the pairing code shown in your AgentMast terminal.');
    } else if (supplied === code) {
      completed = true;
      const saved = finish({ chatId: ctx.chat.id, userId: ctx.from.id });
      await ctx.reply(saved ? 'AgentMast paired. Approval requests will appear in this chat when AgentMast is running.'
        : 'AgentMast could not save this pairing.');
    } else {
      const nextAttempts = senderAttempts + 1;
      attempts.set(ctx.from.id, nextAttempts);
      await ctx.reply(nextAttempts >= MAX_ATTEMPTS ? 'Too many invalid attempts for this user.' : 'Invalid pairing code.');
    }
  });
}

async function readBotToken() {
  if (process.env.AGENTDECK_TELEGRAM_TOKEN) return process.env.AGENTDECK_TELEGRAM_TOKEN.trim();
  let savedToken: string | undefined;
  try {
    savedToken = loadTelegramConfig()?.token;
  } catch {
    console.warn('Enter a new token to replace the unreadable Telegram configuration.');
  }
  const output = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  const closed = new AbortController();
  rl.once('close', () => closed.abort());
  rl.once('SIGINT', () => rl.close());
  process.stderr.write(savedToken ? 'BotFather token (Enter to reuse the saved token): ' : 'BotFather token: ');
  try {
    return (await rl.question('', { signal: closed.signal })).trim() || savedToken;
  } finally {
    rl.close();
    process.stderr.write('\n');
  }
}

export async function setupTelegram() {
  const token = await readBotToken();
  if (!validBotToken(token)) throw new Error('Enter a valid bot token from BotFather.');
  const bot = createTelegramBot(token);
  try {
    bot.botInfo = await bot.api.getMe(botApiSignal(AbortSignal.timeout(15_000)));
  } catch (error) {
    throw new Error(telegramFailure(error));
  }
  const username = bot.botInfo.username ?? bot.botInfo.active_usernames?.[0];
  if (!username) throw new Error('This bot has no public username. Configure one in BotFather before pairing.');

  const code = randomInt(1_000_000).toString().padStart(6, '0');
  const startsAt = Date.now();
  const controller = new AbortController();
  let paired: TelegramConfig | undefined;
  let storageError = false;
  const expire = setTimeout(() => controller.abort(), PAIRING_DURATION_MS);
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  installPairing(bot, code, startsAt, chat => {
    if (controller.signal.aborted) return false;
    if (chat) {
      try {
        const config = { token, ...chat };
        saveTelegramConfig(config);
        paired = config;
      } catch {
        storageError = true;
      }
    }
    controller.abort();
    return !!paired;
  });

  try {
    console.log(`Open https://t.me/${username} and send /start ${code}`);
    console.log('The pairing code expires in 5 minutes.');
    await pollTelegram(bot, ['message'], controller.signal, console.warn);
    if (storageError) throw new Error('Could not save the Telegram pairing.');
    if (!paired) throw new Error('Pairing ended. Run agentmast telegram setup for a new code.');
    console.log('Telegram paired. Start AgentMast with agentmast up.');
  } finally {
    clearTimeout(expire);
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}
