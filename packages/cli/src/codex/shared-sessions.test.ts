import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SharedSessions } from './shared-sessions.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const id = '018fedcb-1234-7890-abcd-0123456789ab';
it('creates a new thread using the supplied existing home and only sends the cwd', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline = require('node:readline');
readline.createInterface({input: process.stdin}).on('line', line => {
 const msg = JSON.parse(line);
 if (msg.method === 'initialize') process.stdout.write(JSON.stringify({id: msg.id, result: {codexHome: process.env.CODEX_HOME}}) + '\\n');
 if (msg.method === 'thread/start') {
   if (Object.keys(msg.params).join(',') !== 'cwd') process.exit(1);
   process.stdout.write(JSON.stringify({id: msg.id, result: {thread: {id: '${id}', cwd: msg.params.cwd, ephemeral: false}}}) + '\\n');
 }
});
`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  const changed = vi.fn();
  manager.subscribe(changed);
  try {
    await expect(manager.create('relative')).rejects.toThrow('working directory');
    expect(await manager.create('/workspace')).toEqual({ id, cwd: '/workspace', status: 'open' });
    expect(manager.snapshot()).toEqual({ threads: [{ id, cwd: '/workspace', status: 'open' }], approvals: [] });
    expect(changed).toHaveBeenCalled();
  } finally { await manager.close(); }
  expect(manager.snapshot().threads[0].status).toBe('disconnected');
  await expect(manager.create('/workspace')).rejects.toThrow('closed');
});
