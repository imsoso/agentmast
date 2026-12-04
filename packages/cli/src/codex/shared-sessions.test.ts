import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SharedSessions } from './shared-sessions.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const id = '018fedcb-1234-7890-abcd-0123456789ab';
it('suppresses only confirmed thread and session identities during creation and a running turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-identities-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline = require('node:readline');
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const msg = JSON.parse(line);
 if (msg.method === 'initialize') send({id:msg.id,result:{codexHome:process.env.CODEX_HOME}});
 if (msg.method === 'thread/start') setTimeout(() => send({id:msg.id,result:{thread:{id:'${id}',sessionId:'managed-session',cwd:'/workspace',ephemeral:false}}}), 100);
 if (msg.method === 'turn/start') send({id:msg.id,result:{turn:{id:'turn'}}});
});
`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  try {
    const creating = manager.create('/workspace');
    expect(manager.suppressCodexHook('desktop')).toBe(false);
    expect(manager.suppressCodexHook(id)).toBe(false);
    await creating;
    expect(manager.suppressCodexHook(id)).toBe(true);
    expect(manager.suppressCodexHook('managed-session')).toBe(true);
    await manager.send(id, 'hello');
    expect(manager.snapshot().threads[0].status).toBe('running');
    expect(manager.suppressCodexHook('desktop')).toBe(false);
    expect(manager.suppressCodexHook('cli')).toBe(false);
  } finally { await manager.close(); }
});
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
    expect(manager.snapshot()).toEqual({ threads: [{ id, cwd: '/workspace', status: 'open', messages: [] }], approvals: [], inputs: [] });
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
   send({method:'thread/tokenUsage/updated',params:{threadId:'${id}',turnId:'turn',tokenUsage:{total:{inputTokens:100,cachedInputTokens:30,cacheWriteInputTokens:10,outputTokens:20}}}});
   send({method:'thread/tokenUsage/updated',params:{threadId:'${id}',turnId:'wrong',tokenUsage:{total:{inputTokens:999,cachedInputTokens:0,outputTokens:0}}}});
   send({method:'thread/tokenUsage/updated',params:{threadId:'${id}',turnId:'turn',tokenUsage:{total:{inputTokens:2,cachedInputTokens:3,outputTokens:0}}}});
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
    expect(manager.snapshot().threads[0].tokens).toEqual({ input: 60, output: 20, cacheRead: 30, cacheCreation: 10 });
    const approval = manager.snapshot().approvals[0];
    expect(manager.decide('wrong', approval.id, 'accept')).toBe('not_found');
    expect(manager.decide(id, approval.id, 'acceptForSession')).toBe('invalid');
    const hash = createHash('sha256').update(JSON.stringify(approval.view)).digest('hex');
    expect(manager.decideTelegram(id, approval.id, 'accept', hash)).toBe('not_found');
    manager.telegramDelivery(approval.id, true);
    expect(manager.decideTelegram(id, approval.id, 'accept', 'wrong')).toBe('invalid');
    expect(manager.decideTelegram(id, approval.id, 'accept', hash)).toBe('submitted');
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
    const first = manager.resume(id);
    await expect(manager.resume(id)).rejects.toThrow('cannot be resumed');
    expect((await first).messages).toEqual([{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'hi' }]);
    await expect(manager.resume(id)).rejects.toThrow('cannot be resumed');
  } finally { await manager.close(); }
});

it('recovers a disconnected managed thread only after checking its upstream status', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-recover-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline = require('node:readline');
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const msg = JSON.parse(line);
 if (msg.method === 'initialize') send({id:msg.id,result:{codexHome:process.env.CODEX_HOME}});
 if (msg.method === 'thread/start') send({id:msg.id,result:{thread:{id:'${id}',cwd:'/workspace',ephemeral:false}}});
 if (msg.method === 'turn/start') { send({id:msg.id,result:{turn:{id:'turn'}}}); setTimeout(() => process.exit(0), 20); }
 if (msg.method === 'thread/read') send({id:msg.id,result:{thread:{id:'${id}',status:{type:'idle'},turns:[]}}});
 if (msg.method === 'thread/resume') send({id:msg.id,result:{thread:{id:'${id}',cwd:'/workspace',ephemeral:false,status:{type:'idle'}}}});
});
`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  try {
    await manager.create('/workspace');
    await expect(manager.resume(id)).rejects.toThrow('cannot be resumed');
    await manager.send(id, 'hello');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].status).toBe('disconnected'));
    expect((await manager.resume(id)).status).toBe('open');
    expect(manager.snapshot().threads).toHaveLength(1);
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

it('routes blocking questions by ID without retaining secret answers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-question-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize'){if(m.params.capabilities?.experimentalApi!==true)process.exit(2);send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.171.0-alpha.13.2'}});}
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'question',method:'item/tool/requestUserInput',params:{threadId:'${id}',turnId:'turn',itemId:'item',isBlocking:true,questions:[{id:'choice',header:'Choice',question:'Choose',isOther:false,isSecret:false,options:[{label:'A',description:'Option A'}]},{id:'secret',header:'Secret',question:'Enter value',isOther:true,isSecret:true,options:null}]}});}
if(m.id==='question'){const a=m.result?.answers;if(a?.choice?.answers?.[0]!=='A'||a?.secret?.answers?.[0]!=='synthetic-secret')process.exit(3);send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'question'}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setInputWebAvailable(true);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().inputs).toHaveLength(1));
    const request = manager.snapshot().inputs[0];
    manager.telegramDelivery(request.id, true);
    const hash = createHash('sha256').update(JSON.stringify(request.questions)).digest('hex');
    expect(manager.answerTelegram(id, request.id, { choice:'A', secret:'synthetic-secret' }, hash)).toBe('not_found');
    expect(manager.answer('wrong-thread', request.id, { choice:'A', secret:'synthetic-secret' })).toBe('not_found');
    expect(manager.answer(id, request.id, { choice:'wrong', secret:'synthetic-secret' })).toBe('invalid');
    expect(manager.answer(id, request.id, { choice:'A', secret:'synthetic-secret' })).toBe('submitted');
    expect(manager.answer(id, request.id, { choice:'A', secret:'synthetic-secret' })).toBe('submitting');
    expect(JSON.stringify(manager.snapshot())).not.toContain('synthetic-secret');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].status).toBe('open'));
    expect(manager.snapshot().inputs).toEqual([]);
    expect(JSON.stringify(manager.snapshot())).not.toContain('synthetic-secret');
  } finally { await manager.close(); }
});

it('interrupts a blocking question when no capable webpage is connected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-offline-question-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.171.0-alpha.13.2'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'question',method:'item/tool/requestUserInput',params:{threadId:'${id}',turnId:'turn',itemId:'item',isBlocking:true,questions:[{id:'q',header:'',question:'Question?',isOther:true,isSecret:false,options:null}]}});}
if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'interrupted'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].result).toContain('Question expired'), { timeout: 8000, interval: 100 });
    expect(manager.snapshot().threads[0].status).toBe('open');
    expect(manager.snapshot().inputs).toEqual([]);
  } finally { await manager.close(); }
}, 12_000);

it('requires the exact displayed diff hash for a version-verified file approval', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-file-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.171.0-alpha.13.2'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({method:'item/started',params:{threadId:'${id}',turnId:'turn',item:{type:'fileChange',id:'item',status:'inProgress',changes:[{path:'/tmp/file',kind:{type:'update',move_path:null},diff:'@@ -1 +1 @@\\n-old\\n+new\\n'}]}}});send({id:'file',method:'item/fileChange/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item'}});}
if(m.id==='file'){send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'file'}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setWebAvailable(true);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().approvals).toHaveLength(1));
    const approval = manager.snapshot().approvals[0];
    expect(approval.view.kind).toBe('file');
    expect(approval.view.contextComplete).toBe(true);
    expect(manager.decide(id, approval.id, 'accept')).toBe('invalid');
    expect(manager.decide(id, approval.id, 'accept', 'a'.repeat(64))).toBe('invalid');
    manager.telegramDelivery(approval.id, true);
    expect(manager.decideTelegram(id, approval.id, 'accept', 'a'.repeat(64))).toBe('invalid');
    expect(manager.decideTelegram(id, approval.id, 'acceptForSession', approval.contextHash!)).toBe('invalid');
    expect(manager.decideTelegram(id, approval.id, 'accept', approval.contextHash!)).toBe('submitted');
    expect(manager.decide(id, approval.id, 'acceptForSession', approval.contextHash)).toBe('submitting');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].status).toBe('open'));
  } finally { await manager.close(); }
});

it('rejects an old file review if the proposed patch changes while pending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-file-update-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.171.0-alpha.13.2'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({method:'item/started',params:{threadId:'${id}',turnId:'turn',item:{type:'fileChange',id:'item',status:'inProgress',changes:[{path:'/tmp/file',kind:{type:'update',move_path:null},diff:'@@ -1 +1 @@\\n-old\\n+new\\n'}]}}});send({id:'file',method:'item/fileChange/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item'}});setTimeout(()=>send({method:'item/fileChange/patchUpdated',params:{threadId:'${id}',turnId:'turn',itemId:'item',changes:[{path:'/tmp/file',kind:{type:'update',move_path:null},diff:'@@ -1 +1 @@\\n-old\\n+different\\n'}]}}),150);}
if(m.id==='file'){send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'file'}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setWebAvailable(true);
  let firstHash: string | undefined;
  manager.subscribe(() => { const approval = manager.snapshot().approvals[0]; if (approval?.view.kind === 'file' && approval.view.contextComplete) firstHash ??= approval.contextHash; });
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().approvals[0]?.view.contextComplete).toBe(false));
    const approval = manager.snapshot().approvals[0];
    expect(firstHash).toBeDefined();
    manager.telegramDelivery(approval.id, true);
    expect(manager.decideTelegram(id, approval.id, 'accept', firstHash!)).toBe('invalid');
    expect(manager.decide(id, approval.id, 'accept', firstHash)).toBe('invalid');
    expect(manager.decide(id, approval.id, 'decline')).toBe('submitted');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].status).toBe('open'));
  } finally { await manager.close(); }
});

it('does not submit a file decision after its item has completed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-shared-file-completed-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.171.0-alpha.13.2'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({method:'item/started',params:{threadId:'${id}',turnId:'turn',item:{type:'fileChange',id:'item',status:'inProgress',changes:[{path:'/tmp/file',kind:{type:'update',move_path:null},diff:'@@ -1 +1 @@\\n-old\\n+new\\n'}]}}});send({id:'file',method:'item/fileChange/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item'}});setTimeout(()=>send({method:'item/completed',params:{threadId:'${id}',turnId:'turn',item:{id:'item',type:'fileChange',status:'completed'}}}),100);}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setWebAvailable(true);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().approvals[0]?.view.available).toEqual([]));
    const approval = manager.snapshot().approvals[0];
    expect(manager.decide(id, approval.id, 'decline')).toBe('invalid');
    expect(manager.decide(id, approval.id, 'accept', approval.contextHash)).toBe('invalid');
  } finally { await manager.close(); }
});

it.each(['turn', 'session'] as const)('sends only the selected permission subset for the verified request and %s', async scope => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-permissions-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.173.0-alpha.4.1'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'permissions',method:'item/permissions/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item',cwd:'/workspace',environmentId:'local',permissions:{network:{enabled:true},fileSystem:{read:['/workspace/a'],write:null,entries:[{path:{type:'path',path:'/workspace/a'},access:'read'}]}}}});}
if(m.id==='permissions'){if(JSON.stringify(m.result)!==JSON.stringify({permissions:{fileSystem:{read:['/workspace/a'],write:null}},scope:'${scope}'}))process.exit(3);send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'permissions'}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setWebAvailable(true);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().approvals).toHaveLength(1));
    const approval = manager.snapshot().approvals[0];
    expect(approval.view.kind).toBe('permission');
    expect(manager.decide('wrong', approval.id, 'grant', approval.contextHash, ['read:1'], 'turn')).toBe('not_found');
    expect(manager.decide(id, approval.id, 'grant', 'a'.repeat(64), ['read:1'], 'turn')).toBe('invalid');
    expect(manager.decide(id, approval.id, 'grant', approval.contextHash, ['invalid'], 'turn')).toBe('invalid');
    expect(manager.decide(id, approval.id, 'grant', approval.contextHash, ['read:1'], 'forever')).toBe('invalid');
    expect(manager.permissionTelegram(id, approval.id, 'grant', ['read:1'], approval.contextHash!)).toBe('not_found');
    manager.telegramDelivery(approval.id, true);
    expect(manager.permissionTelegram(id, approval.id, 'grant', ['read:1'], 'wrong')).toBe('invalid');
    expect(manager.permissionTelegram(id, approval.id, 'grant', ['invalid'], approval.contextHash!)).toBe('invalid');
    expect(manager.permissionTelegram(id, approval.id, 'grant', ['read:1'], approval.contextHash!, scope)).toBe('submitted');
    expect(manager.decide(id, approval.id, 'grant', approval.contextHash, ['read:1'], 'turn')).toBe('submitting');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].result).toBe('completed'));
    expect(manager.snapshot().approvals).toEqual([]);
  } finally { await manager.close(); }
});

it('lists bounded recent persisted threads without exposing upstream metadata', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-list-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline = require('node:readline');
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const m = JSON.parse(line);
 if (m.method === 'initialize') send({id:m.id,result:{codexHome:process.env.CODEX_HOME}});
 if (m.method === 'thread/list') send({id:m.id,result:{data:[{id:'${id}',cwd:'/workspace',ephemeral:false,name:'Example',path:'/private'}, {id:'bad',cwd:'/workspace',ephemeral:false}]}});
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  try { expect(await manager.listRecent()).toEqual([{ id, cwd: '/workspace', title: 'Example' }]); }
  finally { await manager.close(); }
});

it('accepts a non-secret Telegram answer once and rejects a competing web answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-telegram-answer-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.173.0-alpha.4.1'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'q',method:'item/tool/requestUserInput',params:{threadId:'${id}',turnId:'turn',itemId:'item',isBlocking:true,questions:[{id:'choice',header:'Choice',question:'Choose',isOther:false,isSecret:false,options:[{label:'A',description:''}]}]}});}
if(m.id==='q'){if(m.result?.answers?.choice?.answers?.[0]!=='A')process.exit(3);send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'q'}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setInputWebAvailable(true);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().inputs).toHaveLength(1));
    const input = manager.snapshot().inputs[0];
    const hash = createHash('sha256').update(JSON.stringify(input.questions)).digest('hex');
    manager.telegramDelivery(input.id, true);
    expect(manager.answerTelegram(id, input.id, { choice: 'wrong' }, hash)).toBe('invalid');
    expect(manager.answerTelegram(id, input.id, { choice: 'A' }, hash)).toBe('submitted');
    expect(manager.answer(id, input.id, { choice: 'A' })).toBe('submitting');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].status).toBe('open'));
  } finally { await manager.close(); }
});

it('allows a verified move only for the exact displayed review', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-move-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.173.0-alpha.4.1'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({method:'item/started',params:{threadId:'${id}',turnId:'turn',item:{type:'fileChange',id:'item',status:'inProgress',changes:[{path:'/tmp/from',kind:{type:'update',move_path:'/tmp/to'},diff:'@@ -1 +1 @@\\n-old\\n+new\\n\\n\\nMoved to: /tmp/to'}]}}});send({id:'file',method:'item/fileChange/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item'}});}
if(m.id==='file'){if(m.result?.decision!=='accept')process.exit(3);send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'file'}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const manager = new SharedSessions(executable, dir);
  manager.setWebAvailable(true);
  try {
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().approvals).toHaveLength(1));
    const approval = manager.snapshot().approvals[0];
    expect(approval.view).toMatchObject({ contextComplete: true, available: ['accept', 'decline'], changes: [{ path: '/tmp/from', movePath: '/tmp/to' }] });
    expect(manager.decide(id, approval.id, 'acceptForSession', approval.contextHash)).toBe('invalid');
    expect(manager.decide(id, approval.id, 'accept', 'bad')).toBe('invalid');
    expect(manager.decide(id, approval.id, 'accept', approval.contextHash)).toBe('submitted');
    await vi.waitFor(() => expect(manager.snapshot().threads[0].result).toBe('completed'));
  } finally { await manager.close(); }
});
