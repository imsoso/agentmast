import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { replyExcerpt, TOKEN_FIELDS, type TokenUsage } from '@agentdeck/shared';

const run = promisify(execFile);
const zcodeDatabase = () => join(homedir(), '.zcode', 'cli', 'db', 'db.sqlite');

async function queryDatabase(database: string, query: string) {
  const executable = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3';
  const { stdout } = await run(executable, ['-init', process.platform === 'win32' ? 'NUL' : '/dev/null',
    '-batch', '-readonly', '-list', '-separator', '|', database, query], { timeout: 2000, maxBuffer: 4096 });
  return stdout.trim();
}

export async function readZCodeUsage(
  sessionId: string,
  database = zcodeDatabase(),
): Promise<Partial<TokenUsage> | undefined> {
  if (!sessionId || sessionId.length > 512) return;
  const id = Buffer.from(sessionId).toString('hex');
  // ZCode's normalized input includes both cache categories. Reasoning is already in output.
  const query = `SELECT SUM(input_tokens - coalesce(cache_read_input_tokens, 0) - coalesce(cache_creation_input_tokens, 0)),
      SUM(output_tokens), SUM(cache_read_input_tokens), SUM(cache_creation_input_tokens)
    FROM model_usage WHERE session_id = CAST(X'${id}' AS TEXT) AND status = 'completed'
      AND (raw_usage_json IS NOT NULL OR input_tokens > 0 OR output_tokens > 0);`;
  const stdout = await queryDatabase(database, query);
  const usage: Partial<TokenUsage> = {};
  stdout.split('|').forEach((value, index) => {
    const field = TOKEN_FIELDS[index];
    const count = Number(value);
    if (field && /^\d+$/.test(value) && Number.isSafeInteger(count)) usage[field] = count;
  });
  if (Object.keys(usage).length) return usage;
}

export async function readZCodeReply(sessionId: string, database = zcodeDatabase()): Promise<string | undefined> {
  if (!sessionId || sessionId.length > 512) return;
  const id = Buffer.from(sessionId).toString('hex');
  const query = `SELECT json_quote(substr(trim(json_extract(part.data, '$.text')), 1, 361))
    FROM message JOIN part ON part.message_id = message.id AND part.session_id = message.session_id
    WHERE message.session_id = CAST(X'${id}' AS TEXT) AND json_extract(message.data, '$.role') = 'assistant'
      AND json_extract(message.data, '$.finish') = 'stop' AND json_extract(part.data, '$.type') = 'text'
      AND coalesce(json_extract(part.data, '$.synthetic'), 0) = 0 AND trim(json_extract(part.data, '$.text')) <> ''
    ORDER BY message.sequence DESC NULLS LAST, message.time_created DESC, part.sequence ASC NULLS LAST, part.time_created ASC LIMIT 1;`;
  const value = await queryDatabase(database, query);
  if (value) return replyExcerpt(JSON.parse(value));
}
