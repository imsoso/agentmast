import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

it.each(['remote', 'ide', 'cancel', 'cached', 'changed', 'fallback'] as const)('sends one original ACP decision when %s wins', async winner => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-acp-'));
  const fixture = join(dir,'agent.cjs');
  writeFileSync(fixture, `const rl=require('node:readline').createInterface({input:process.stdin});const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');rl.on('line',line=>{const m=JSON.parse(line);if(m.method==='session/new')send({jsonrpc:'2.0',id:m.id,result:{sessionId:'s'}});else if(m.method==='test/request'){if(m.params?.cached)send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'tool_call',toolCallId:'t',title:'Run',kind:'execute',rawInput:{command:'pwd'}}}});send({jsonrpc:'2.0',id:7,method:'session/request_permission',params:{sessionId:'s',toolCall:m.params?.cached?{toolCallId:'t'}:{toolCallId:'t',title:'Run',kind:'execute',rawInput:{command:'pwd'}},options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject once',kind:'reject_once'},{optionId:'persist',name:'Always',kind:'allow_always'}]}});}else if(m.method==='test/change')send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'tool_call_update',toolCallId:'t',rawInput:{command:'different'}}}});else if(m.id===7)send({jsonrpc:'2.0',method:'test/observed',params:{response:m}});});rl.on('close',()=>process.exit(0));`);
  let response: ServerResponse | undefined;
  const events: Array<Record<string, unknown>> = [];
  const server = createServer((req,res) => {
    if (req.url === '/api/approvals') { req.resume(); response=res; }
    else if (req.url === '/api/events') { let data=''; req.on('data',chunk => { data+=chunk; }); req.on('end',() => { events.push(JSON.parse(data)); res.writeHead(202).end(); }); }
    else res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0,'127.0.0.1',resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test port');
  writeFileSync(join(dir,'port'),String(address.port)); writeFileSync(join(dir,'token'),'a'.repeat(64));
  const tsx = createRequire(import.meta.url).resolve('tsx');
  const entry = fileURLToPath(new URL('../bin.ts',import.meta.url));
  const proxy = spawn(process.execPath,['--import',tsx,entry,'acp-proxy','--',process.execPath,fixture],{env:{...process.env,AGENTDECK_STATE_DIR:dir},stdio:['pipe','pipe','pipe']});
  proxy.stderr.resume();
  const messages: Array<Record<string, any>> = [];
  const lines = createInterface({input:proxy.stdout}); lines.on('line',line => { messages.push(JSON.parse(line)); });
  try {
    proxy.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'session/new',params:{cwd:'/workspace',mcpServers:[]}})+'\n');
    await vi.waitFor(() => expect(messages.some(m => m.id === 1 && m.result?.sessionId === 's')).toBe(true));
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({sessionId:'s',kind:'antigravity',cwd:'/workspace',type:'notify'})));
    proxy.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'test/request',params:{cached:winner === 'cached' || winner === 'changed'}})+'\n');
    await vi.waitFor(() => { expect(messages.some(m => m.method === 'session/request_permission')).toBe(true); expect(response).toBeDefined(); });
    if (winner === 'remote' || winner === 'cached') response!.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({approvalId:'approval',by:'web',action:'approve'}));
    else {
      if (winner === 'fallback') { response!.writeHead(204).end(); await new Promise(resolve => setTimeout(resolve,50)); }
      if (winner === 'cancel') proxy.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:'s'}})+'\n');
      if (winner === 'changed') {
        proxy.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'test/change'})+'\n');
        await vi.waitFor(() => expect(messages.some(m => m.params?.update?.rawInput?.command === 'different')).toBe(true));
        if (!response!.destroyed) response!.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({approvalId:'approval',by:'web',action:'approve'}));
      }
      proxy.stdin.write(JSON.stringify({jsonrpc:'2.0',id:7,result:{outcome:winner === 'cancel' ? {outcome:'cancelled'} : {outcome:'selected',optionId:'no'}}})+'\n');
    }
    await vi.waitFor(() => expect(messages.filter(m => m.method === 'test/observed')).toHaveLength(1));
    const observed = messages.find(m => m.method === 'test/observed')!.params.response;
    expect(observed.result.outcome).toEqual(winner === 'remote' || winner === 'cached' ? {outcome:'selected',optionId:'yes'} : winner === 'cancel' ? {outcome:'cancelled'} : {outcome:'selected',optionId:'no'});
    if (winner === 'remote' || winner === 'cached') proxy.stdin.write(JSON.stringify({jsonrpc:'2.0',id:7,result:{outcome:{outcome:'selected',optionId:'no'}}})+'\n');
    await new Promise(resolve => setTimeout(resolve,100));
    expect(messages.filter(m => m.method === 'test/observed')).toHaveLength(1);
    proxy.stdin.end();
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ sessionId: 's', kind: 'antigravity', type: 'session_end' })));
    expect(events.every(event => event.transcriptPath === undefined)).toBe(true);
  } finally {
    proxy.stdin.end();
    if (proxy.exitCode === null) await Promise.race([once(proxy,'exit'),new Promise(resolve => setTimeout(resolve,2000))]);
    if (proxy.exitCode === null) proxy.kill('SIGKILL');
    response?.destroy(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    lines.close(); rmSync(dir,{recursive:true,force:true});
  }
}, 15_000);

it('reports the resolved Antigravity transcript path for UUID ACP sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-acp-usage-'));
  const geminiDir = join(dir, 'gemini');
  const fixture = join(dir, 'agent.cjs');
  const sessionId = '11111111-2222-4333-8444-555555555555';
  writeFileSync(fixture, `const rl=require('node:readline').createInterface({input:process.stdin});const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');rl.on('line',line=>{const m=JSON.parse(line);if(m.method==='session/new')send({jsonrpc:'2.0',id:m.id,result:{sessionId:${JSON.stringify(sessionId)}}});else if(m.method==='session/prompt')send({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}});});rl.on('close',()=>process.exit(0));`);
  const events: Array<Record<string, unknown>> = [];
  const server = createServer((req, res) => {
    if (req.url === '/api/events') { let data = ''; req.on('data', chunk => { data += chunk; }); req.on('end', () => { events.push(JSON.parse(data)); res.writeHead(202).end(); }); }
    else res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No test port');
  writeFileSync(join(dir, 'port'), String(address.port)); writeFileSync(join(dir, 'token'), 'a'.repeat(64));
  const tsx = createRequire(import.meta.url).resolve('tsx');
  const entry = fileURLToPath(new URL('../bin.ts', import.meta.url));
  const proxy = spawn(process.execPath, ['--import', tsx, entry, 'acp-proxy', '--', process.execPath, fixture, '--gemini-dir', geminiDir, '--app-data-dir=custom-acp'], { env: { ...process.env, AGENTDECK_STATE_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'] });
  proxy.stderr.resume();
  const messages: Array<Record<string, any>> = [];
  const lines = createInterface({ input: proxy.stdout }); lines.on('line', line => { messages.push(JSON.parse(line)); });
  try {
    proxy.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'session/new', params: { cwd: '/workspace', mcpServers: [] } }) + '\n');
    await vi.waitFor(() => expect(messages.some(m => m.id === 1)).toBe(true));
    proxy.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId, prompt: [] } }) + '\n');
    await vi.waitFor(() => expect(messages.some(m => m.id === 2)).toBe(true));
    proxy.stdin.end();
    await once(proxy, 'exit');
    const expectedPath = join(geminiDir, 'custom-acp', 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
    expect(events).toContainEqual(expect.objectContaining({ sessionId, kind: 'antigravity', type: 'notify', transcriptPath: expectedPath }));
    expect(events).toContainEqual(expect.objectContaining({ sessionId, kind: 'antigravity', type: 'prompt', transcriptPath: expectedPath }));
    expect(events).toContainEqual(expect.objectContaining({ sessionId, kind: 'antigravity', type: 'stop', transcriptPath: expectedPath }));
    expect(events).toContainEqual(expect.objectContaining({ sessionId, kind: 'antigravity', type: 'session_end', transcriptPath: expectedPath }));
  } finally {
    proxy.stdin.end();
    if (proxy.exitCode === null) await Promise.race([once(proxy, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
    if (proxy.exitCode === null) proxy.kill('SIGKILL');
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    lines.close(); rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
