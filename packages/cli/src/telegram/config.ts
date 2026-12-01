import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stateDir, writeAtomically } from '../local-state.js';

export interface TelegramConfig {
  token: string;
  chatId: number;
  userId: number;
}

export function validBotToken(token: unknown): token is string {
  return typeof token === 'string' && /^\d+:[A-Za-z0-9_-]+$/.test(token);
}

export function loadTelegramConfig(): TelegramConfig | undefined {
  let contents: string;
  try {
    contents = readFileSync(join(stateDir(), 'telegram.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error('Could not read the Telegram configuration');
  }

  try {
    const config = JSON.parse(contents) as Partial<TelegramConfig>;
    if (validBotToken(config.token) && Number.isSafeInteger(config.chatId) && Number.isSafeInteger(config.userId)) {
      return config as TelegramConfig;
    }
  } catch {
    // Avoid printing the file contents, including the bot token.
  }
  throw new Error('Invalid Telegram configuration. Run agentdeck telegram setup.');
}

export function saveTelegramConfig(config: TelegramConfig) {
  const directory = stateDir();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeAtomically(join(directory, 'telegram.json'), JSON.stringify(config) + '\n');
}
