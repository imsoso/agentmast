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
    expect(await manager.create('/workspace')).toEqual({ id, cwd: '/workspace', status: 'open', messages: [] });
    expect(manager.snapshot()).toEqual({ threads: [{ id, cwd: '/workspace', status: 'open', messages: [] }], approvals: [] });
    expect(changed).toHaveBeenCalled();
  } finally { await manager.close(); }
  expect(manager.snapshot().threads[0].status).toBe('disconnected');
  await expect(manager.create('/workspace')).rejects.toThrow('closed');
});

it('sends a turn, reserves an explicit command decision once, and waits for the upstream result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-turn-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline = require('node:readline');
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
readline.createInterface({input: process.stdin}).on('line', line => {
 const msg = JSON.parse(line);
 if (msg.method === 'initialize') send({id: msg.id, result: {codexHome: process.env.CODEX_HOME}});
 if (msg.method === 'thread/start') send({id: msg.id, result: {thread: {id:'${id}', cwd:msg.params.cwd, ephemeral:false}}});
 if (msg.method === 'turn/start') {
   send({method:'turn/started', params:{threadId:'${id}',turn:{id:'turn'}}});
   send({id:msg.id,result:{turn:{id:'turn'}}});
   send({id:'approval',method:'item/commandExecution/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item',kind:'command',command:'pwd',cwd:'/workspace',availableDecisions:['accept','decline']}});
 }
 if (msg.id === 'approval') {
   send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'approval'}});
   send({method:'item/agentMessage/delta',params:{threadId:'${id}',turnId:'turn',itemId:'message',delta:'finish'}});
   send({method:'item/completed',params:{threadId:'${id}',turnId:'turn',item:{id:'message',type:'agentMessage',text:'finished'}}});
   send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});
 }
});
`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setWebAvailable(true);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'hello');
    await vi.waitFor(() => expect(manager.snapshot().approvals).toHaveLength(1));
    const approval = manager.snapshot().approvals[0];
    expect(manager.decide('wrong', approval.id, 'accept')).toBe('not_found');
    expect(manager.decide(id, approval.id, 'acceptForSession')).toBe('invalid');
    expect(manager.decide(id, approval.id, 'accept')).toBe('submitted');
    expect(manager.decide(id, approval.id, 'accept')).toBe('submitting');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].status).toBe('open'));
    expect(manager.snapshot().threads[0].messages).toEqual([{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'finished' }]);
    expect(manager.snapshot().threads[0].result).toBe('completed');
    expect(manager.snapshot().approvals).toEqual([]);
  } finally { await manager.close(); }
});

it('resumes an inactive saved thread and restores its text history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-resume-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline = require('node:readline');
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const msg=JSON.parse(line);
 if(msg.method==='initialize')send({id:msg.id,result:{codexHome:process.env.CODEX_HOME}});
 if(msg.method==='thread/read')send({id:msg.id,result:{thread:{id:'${id}',status:{type:'notLoaded'},turns:[{items:[{type:'userMessage',content:[{type:'text',text:'hello'}]},{type:'agentMessage',text:'hi'}]}]}}});
 if(msg.method==='thread/resume')send({id:msg.id,result:{thread:{id:'${id}',cwd:'/workspace',ephemeral:false,status:{type:'idle'}}}});
});
`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  try {
    expect((await manager.resume(id)).messages).toEqual([{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'hi' }]);
    await expect(manager.resume(id)).rejects.toThrow('cannot be resumed');
  } finally { await manager.close(); }
});

it('interrupts an unsupported approval instead of approving it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-interrupt-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'approval',method:'item/fileChange/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item'}});}
if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'interrupted'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'change a file');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].status).toBe('open'));
    expect(manager.snapshot().threads[0].result).toContain('Unsupported approval');
    expect(manager.snapshot().approvals).toEqual([]);
  } finally { await manager.close(); }
});

it('allows an active turn to be interrupted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-stop-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});}
if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'interrupted'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'hello');
    await manager.stop(id);
    await vi.waitFor(() => expect(manager.snapshot().threads[0].result).toBe('interrupted'));
    await expect(manager.stop(id)).rejects.toThrow('No interruptible turn');
  } finally { await manager.close(); }
});
