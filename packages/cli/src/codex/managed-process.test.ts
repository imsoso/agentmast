import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ManagedProcess } from './managed-process.js';
import { OwnedThreads } from './owned-threads.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('holds exclusive ownership until the child has actually exited', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-managed-process-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline = require('node:readline');
setInterval(() => {}, 1000);
process.on('SIGTERM', () => setTimeout(() => process.exit(0), 150));
readline.createInterface({input: process.stdin}).on('line', line => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') process.stdout.write(JSON.stringify({id: msg.id, result: {codexHome: process.env.CODEX_HOME}}) + '\\n');
});
`);
  chmodSync(executable, 0o700);
  const manager = await ManagedProcess.start(dir, executable);
  expect(() => new OwnedThreads(dir)).toThrow();
  const closed = manager.close();
  expect(manager.close()).toBe(closed);
  expect(() => new OwnedThreads(dir)).toThrow();
  await closed;
  const next = new OwnedThreads(dir);
  next.close();
});

it('releases the lock after a failed launch is confirmed stopped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-managed-failure-'));
  dirs.push(dir);
  await expect(ManagedProcess.start(dir, join(dir, 'missing'))).rejects.toThrow();
  const next = new OwnedThreads(dir);
  next.close();
});
