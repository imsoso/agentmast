import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { TOKEN_FIELDS, type TokenUsage } from '@agentdeck/shared';

const run = promisify(execFile);

export async function readZCodeUsage(
  sessionId: string,
  database = join(homedir(), '.zcode', 'cli', 'db', 'db.sqlite'),
): Promise<Partial<TokenUsage> | undefined> {
  if (!sessionId || sessionId.length > 512) return;
  const id = Buffer.from(sessionId).toString('hex');
  // ZCode's normalized input includes both cache categories. Reasoning is already in output.
  const query = `SELECT SUM(input_tokens - coalesce(cache_read_input_tokens, 0) - coalesce(cache_creation_input_tokens, 0)),
      SUM(output_tokens), SUM(cache_read_input_tokens), SUM(cache_creation_input_tokens)
    FROM model_usage WHERE session_id = CAST(X'${id}' AS TEXT) AND status = 'completed'
      AND (raw_usage_json IS NOT NULL OR input_tokens > 0 OR output_tokens > 0);`;
  const executable = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3';
  const { stdout } = await run(executable, ['-init', process.platform === 'win32' ? 'NUL' : '/dev/null',
    '-batch', '-readonly', '-list', '-separator', '|', database, query], { timeout: 2000, maxBuffer: 4096 });
  const usage: Partial<TokenUsage> = {};
  stdout.trim().split('|').forEach((value, index) => {
    const field = TOKEN_FIELDS[index];
    const count = Number(value);
    if (field && /^\d+$/.test(value) && Number.isSafeInteger(count)) usage[field] = count;
  });
  if (Object.keys(usage).length) return usage;
}
