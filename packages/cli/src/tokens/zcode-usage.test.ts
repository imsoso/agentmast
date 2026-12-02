import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { readZCodeReply, readZCodeUsage } from './zcode-usage.js';

const sqlite = process.platform === 'darwin' ? '/usr/bin/sqlite3' : 'sqlite3';

it.skipIf(spawnSync(sqlite, ['-version']).status !== 0)('reads only the matching ZCode session and counts input cache once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'agentmast-zcode-test-'));
  const file = join(dir, 'usage.sqlite');
  try {
    const database = spawnSync(sqlite, ['-batch', file, `
      CREATE TABLE model_usage (session_id TEXT, status TEXT, input_tokens INTEGER, output_tokens INTEGER,
        cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER, raw_usage_json TEXT);
      INSERT INTO model_usage VALUES
        ('target', 'completed', 50, 10, 20, 5, '{}'),
        ('target', 'completed', 30, 4, 10, 0, '{}'),
        ('target', 'cancelled', 500, 0, 0, 0, NULL),
        ('other', 'completed', 600, 20, 0, 0, '{}'),
        ('zero', 'completed', 0, 0, 0, 0, '{}'),
        ('missing', 'completed', 0, 0, 0, 0, NULL);`]);
    expect(database.status).toBe(0);
    await expect(readZCodeUsage('target', file)).resolves.toEqual({ input: 45, output: 14, cacheRead: 30, cacheCreation: 5 });
    await expect(readZCodeUsage('zero', file)).resolves.toEqual({ input: 0, output: 0, cacheRead: 0, cacheCreation: 0 });
    await expect(readZCodeUsage('missing', file)).resolves.toBeUndefined();

    const messages = spawnSync(sqlite, ['-batch', file, `
      CREATE TABLE message (id TEXT, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE part (message_id TEXT, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT);
      INSERT INTO message VALUES ('m1','target',1,1,'{"role":"assistant","finish":"stop"}'),
        ('m2','target',2,2,'{"role":"assistant","finish":"tool-calls"}'),
        ('m3','other',3,3,'{"role":"assistant","finish":"stop"}');
      INSERT INTO part VALUES ('m1','target',1,1,'{"type":"reasoning","text":"Hidden reasoning"}'),
        ('m1','target',2,1,'{"type":"text","text":"Public assistant reply"}'),
        ('m2','target',1,2,'{"type":"text","text":"Tool preamble"}'),
        ('m3','other',1,3,'{"type":"text","text":"Other session"}');`]);
    expect(messages.status).toBe(0);
    await expect(readZCodeReply('target', file)).resolves.toBe('Public assistant reply');
    await expect(readZCodeReply('missing', file)).resolves.toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
