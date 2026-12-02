import { setTimeout as delay } from 'node:timers/promises';
import { Bot, GrammyError, type ApiClientOptions } from 'grammy';

export function createTelegramBot(token: string, client?: ApiClientOptions) {
  return new Bot(token, { client: { timeoutSeconds: 30, ...client } });
}

export function botApiSignal(signal: AbortSignal) {
  // grammY's Node declarations use the abort-controller shim. Both signals implement cancellation at runtime.
  return signal as unknown as Parameters<Bot['init']>[0];
}

export function telegramFailure(error: unknown): string {
  if (error instanceof GrammyError) {
    if (error.error_code === 401 || error.error_code === 404) return 'Telegram rejected the bot token.';
    if (error.error_code === 409) return 'Telegram already has an active poller or webhook for this bot.';
    return `Telegram Bot API error ${error.error_code}.`;
  }
  return 'Telegram request failed. Check the network connection.';
}

export function retryableTelegramError(error: unknown): boolean {
  return !(error instanceof GrammyError) || error.error_code === 429 || error.error_code >= 500;
}

export async function pollTelegram(
  bot: Bot,
  allowedUpdates: Array<'message' | 'callback_query'>,
  signal: AbortSignal,
  report: (message: string) => void,
  onAvailability?: (available: boolean) => void,
) {
  let offset: number | undefined;
  let backoff = 1000;
  let recovering = false;
  let available = false;
  while (!signal.aborted) {
    try {
      // Keep the bot's existing webhook settings intact. A competing receiver returns 409.
      if (!bot.isInited()) bot.botInfo = await bot.api.getMe(botApiSignal(signal));
      const updates = await bot.api.getUpdates({ offset, timeout: onAvailability && !available ? 0 : 20, allowed_updates: allowedUpdates }, botApiSignal(signal));
      if (!available) onAvailability?.(true);
      available = true;
      if (recovering) report('Telegram polling reconnected.');
      backoff = 1000;
      recovering = false;
      for (const update of updates) {
        if (signal.aborted) return;
        offset = update.update_id + 1;
        try {
          await bot.handleUpdate(update);
        } catch (error) {
          report(telegramFailure(error));
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      if (available) onAvailability?.(false);
      available = false;
      if (!retryableTelegramError(error)) throw new Error(telegramFailure(error));
      if (!recovering) report('Telegram polling paused while the connection recovers.');
      recovering = true;
      const wait = error instanceof GrammyError && error.parameters.retry_after
        ? error.parameters.retry_after * 1000 : backoff;
      await delay(wait, undefined, { signal }).catch(() => {});
      backoff = Math.min(15_000, backoff * 2);
    }
  }
}
