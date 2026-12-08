import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get as httpGet } from 'node:http';
import WebSocket from 'ws';
import { expect, it, vi } from 'vitest';
import { OperatorCredentials } from '../codex/operator-credentials.js';
import { Bus } from './bus.js';
import { startServer } from './server.js';

it('does not count an unpaired dashboard or invalid managed connection as an actionable channel', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-unpaired-channel-'));
  const credentials = new OperatorCredentials(directory);
  credentials.issue();
  const approvals = vi.fn();
  const inputs = vi.fn();
  const sessions = { snapshot: () => ({ threads: [], approvals: [], inputs: [] }), subscribe: () => () => {}, setWebAvailable: approvals, setInputWebAvailable: inputs, close: async () => {} } as unknown as import('../codex/shared-sessions.js').SharedSessions;
  const bus = new Bus({ mode: 'live' });
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, operatorCredentials: credentials, sharedSessions: sessions }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  const sockets: WebSocket[] = [];
  try {
    const base = server.url.replace('http:', 'ws:');
    const web = new WebSocket(`${base}/ws`, { origin: server.url });
    sockets.push(web);
    await new Promise<void>(resolve => web.once('open', () => resolve()));
    web.send(JSON.stringify({ type: 'hello', role: 'web', supportsInput: true }));
    const invalid = new WebSocket(`${base}/managed/ws`, { origin: server.url });
    sockets.push(invalid);
    await new Promise<void>(resolve => invalid.once('open', () => resolve()));
    invalid.send(JSON.stringify({ type: 'authenticate', token: 'a'.repeat(64), supportsApprovals: true, supportsInput: true }));
    await new Promise<void>(resolve => invalid.once('close', () => resolve()));
    expect(approvals).not.toHaveBeenCalled();
    expect(inputs).not.toHaveBeenCalled();
  } finally { for (const socket of sockets) socket.terminate(); server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true }); }
}, 10_000);

it('filters managed dashboard cards in HTTP and websocket snapshots and after revocation', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-dashboard-auth-'));
  const credentials = new OperatorCredentials(directory);
  const token = credentials.issue();
  const listeners = new Set<() => void>();
  const snapshot = { threads: [{ id: 'managed-id', cwd: '/private/project', status: 'running' as const, messages: [{ role: 'user' as const, text: 'secret message' }], tokens: { input: 42 } }], approvals: [], inputs: [] };
  const sessions = { snapshot: () => snapshot, subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); }, suppressCodexHook: () => false, close: async () => {} } as unknown as import('../codex/shared-sessions.js').SharedSessions;
  const bus = new Bus({ mode: 'live' });
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, operatorCredentials: credentials, sharedSessions: sessions }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  const sockets: WebSocket[] = [];
  try {
    const state = async (credential?: string) => (await (await fetch(`${server.url}/api/state`, { headers: { origin: server.url, ...(credential ? { 'x-agentmast-operator-token': credential } : {}) } })).json() as { sessions: Array<Record<string, unknown>> }).sessions[0];
    for (const credential of [undefined, 'a'.repeat(64)]) {
      expect(await state(credential)).toMatchObject({ title: 'Managed Codex', cwd: '', tokens: {} });
    }
    expect(await state(token)).toMatchObject({ title: 'project', cwd: '/private/project', tokens: { input: 42 } });
    const ws = new WebSocket(server.url.replace('http:', 'ws:') + '/ws', { origin: server.url });
    sockets.push(ws);
    const messages: any[] = [];
    ws.on('message', data => messages.push(JSON.parse(data.toString())));
    await vi.waitFor(() => expect(messages.some(m => m.type === 'snapshot')).toBe(true));
    expect(messages[0].sessions[0]).toMatchObject({ title: 'Managed Codex', cwd: '', tokens: {} });
    ws.send(JSON.stringify({ type: 'hello', role: 'web', operatorToken: token }));
    await vi.waitFor(() => expect(messages.some(m => m.type === 'snapshot' && m.sessions.some((session: { cwd?: string }) => session.cwd === '/private/project'))).toBe(true));
    credentials.revoke();
    for (const listener of listeners) listener();
    await vi.waitFor(() => expect(messages.at(-1)?.session).toMatchObject({ cwd: '', tokens: {} }));
    expect(await state(token)).toMatchObject({ cwd: '', tokens: {} });
    expect(JSON.stringify(messages)).not.toContain('secret message');
  } finally { for (const socket of sockets) socket.terminate(); server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true }); }
}, 10_000);

it('requires an operator credential and a trusted origin for managed HTTP and WebSocket access', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-managed-auth-'));
  const credentials = new OperatorCredentials(directory);
  const token = credentials.issue();
  const bus = new Bus({ mode: 'live' });
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, token: 'hook-token', operatorCredentials: credentials }); }
  catch (error) {
    rmSync(directory, { recursive: true, force: true });
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip();
    throw error;
  }
  const url = new URL(server.url);
  const origin = server.url;
  const wsUrl = `ws://${url.host}/managed/ws`;
  const sockets: WebSocket[] = [];
  try {
    const get = (headers: Record<string, string> = {}) => fetch(`${server.url}/api/managed/state`, { headers });
    const control = (credential?: string) => fetch(`${server.url}/api/managed/threads`, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...(credential ? { 'x-agentmast-operator-token': credential } : {}) }, body: '{}' });
    expect((await get({ origin })).status).toBe(403);
    const badHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      httpGet(`${server.url}/api/managed/state`, { headers: { origin, host: 'evil.example', 'x-agentmast-operator-token': token } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    expect(badHostStatus).toBe(421);
    expect((await get({ origin, 'x-agentmast-operator-token': 'a'.repeat(64) })).status).toBe(403);
    expect((await control()).status).toBe(403);
    expect((await control('a'.repeat(64))).status).toBe(403);
    expect((await get({ origin: 'http://evil.example', 'x-agentmast-operator-token': token })).status).toBe(403);
    const response = await get({ origin, 'x-agentmast-operator-token': token });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ threads: [], approvals: [] });
    expect((await fetch(`${server.url}/api/managed/threads`, { method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-agentmast-operator-token': token }, body: '{}' })).status).toBe(404);

    const badOrigin = new WebSocket(wsUrl, { origin: 'http://evil.example' });
    sockets.push(badOrigin);
    await new Promise<void>(resolve => { badOrigin.on('error', () => resolve()); });
    const invalid = new WebSocket(wsUrl, { origin });
    sockets.push(invalid);
    await new Promise<void>(resolve => invalid.once('open', () => resolve()));
    invalid.send(JSON.stringify({ type: 'authenticate', token: 'a'.repeat(64) }));
    const messages: string[] = [];
    invalid.on('message', data => messages.push(data.toString()));
    await new Promise<void>(resolve => invalid.once('close', () => resolve()));
    expect(messages).toEqual([]);

    const valid = new WebSocket(wsUrl, { origin });
    sockets.push(valid);
    await new Promise<void>(resolve => valid.once('open', () => resolve()));
    const snapshot = new Promise<string>(resolve => valid.once('message', data => resolve(data.toString())));
    valid.send(JSON.stringify({ type: 'authenticate', token }));
    expect(JSON.parse(await snapshot)).toEqual({ type: 'snapshot', threads: [], approvals: [] });
    const closed = new Promise<void>(resolve => valid.once('close', () => resolve()));
    credentials.revoke();
    expect((await get({ origin, 'x-agentmast-operator-token': token })).status).toBe(403);
    expect((await control(token)).status).toBe(403);
    await closed;
  } finally {
    for (const socket of sockets) socket.terminate();
    server.close();
    bus.reset();
    rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);

it('removes web creation, resume, recent, chat and manual pairing routes', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-removed-routes-'));
  const credentials = new OperatorCredentials(directory); const token = credentials.issue();
  const bus = new Bus({ mode: 'live' });
  const sessions = { snapshot: () => ({ threads: [], approvals: [], inputs: [] }), subscribe: () => () => {}, close: async () => {} } as unknown as import('../codex/shared-sessions.js').SharedSessions;
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, token: 'hook-token', operatorCredentials: credentials, sharedSessions: sessions }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  try {
    for (const path of ['/api/managed/threads', '/api/managed/recent', '/api/managed/resume', '/api/managed/threads/thread/messages', '/api/operator/pairing/begin', '/api/operator/pairing/confirm', '/api/operator/pairing/claim']) {
      const response = await fetch(`${server.url}${path}`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json', 'x-agentmast-operator-token': token }, body: '{}' });
      expect(response.status).toBe(404);
    }
  } finally { server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true }); }
}, 10_000);

it('keeps conversation and approval content on the authenticated channel', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-managed-flow-'));
  const credentials = new OperatorCredentials(directory);
  const token = credentials.issue();
  const bus = new Bus({ mode: 'live' });
  const { SharedSessions } = await import('../codex/shared-sessions.js');
  const { chmodSync, writeFileSync } = await import('node:fs');
  const executable = join(directory, 'codex');
  const id = '018fedcb-1234-7890-abcd-0123456789ab';
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'approval',method:'item/commandExecution/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item',kind:'command',cwd:'/tmp',command:'private-command',availableDecisions:['accept','decline']}});}
if(m.id==='approval'){send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'approval'}});send({method:'item/completed',params:{threadId:'${id}',turnId:'turn',item:{type:'agentMessage',text:'private-answer'}}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const sessions = new SharedSessions(executable, directory);
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, operatorCredentials: credentials, sharedSessions: sessions }); }
  catch (error) {
    rmSync(directory, { recursive: true, force: true });
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip();
    throw error;
  }
  const ws = new WebSocket(`ws://${new URL(server.url).host}/managed/ws`, { origin: server.url });
  const snapshots: any[] = [];
  try {
    ws.on('message', data => snapshots.push(JSON.parse(data.toString())));
    await new Promise<void>(resolve => ws.once('open', () => resolve()));
    ws.send(JSON.stringify({ type:'authenticate', token, supportsApprovals:true }));
    await new Promise<void>(resolve => ws.once('message', () => resolve()));
    const post = (path: string, body: unknown) => fetch(`${server.url}${path}`, { method:'POST', headers:{'content-type':'application/json',origin:server.url,'x-agentmast-operator-token':token},body:JSON.stringify(body) });
    await sessions.create('/tmp');
    await sessions.send(id, 'private-message');
    await vi.waitFor(() => expect(snapshots.at(-1)?.approvals).toHaveLength(1));
    const approval = snapshots.at(-1).approvals[0];
    expect(approval.view.command).toBe('private-command');
    expect((await post(`/api/managed/threads/${id}/approvals/${approval.id}`,{decision:'accept'})).status).toBe(202);
    await vi.waitFor(() => expect(snapshots.at(-1)?.threads[0]?.result).toBe('completed'));
    expect(JSON.stringify(snapshots.at(-1))).toContain('private-answer');
    const publicState = await (await fetch(`${server.url}/api/state`)).text();
    expect(publicState).not.toContain('private-');
    expect(publicState).not.toContain(id);
  } finally { ws.terminate(); await sessions.close(); server.close(); bus.reset(); rmSync(directory,{recursive:true,force:true}); }
}, 15_000);

it('exchanges a local CLI ticket exactly once and rejects untrusted origins', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-bootstrap-http-'));
  const credentials = new OperatorCredentials(directory); const bus = new Bus({ mode: 'live' });
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, token: 'hook-token', operatorCredentials: credentials }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  try {
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${server.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    expect((await post('/api/operator/bootstrap/issue', {})).status).toBe(403);
    expect((await post('/api/operator/bootstrap/issue', {}, { origin: server.url, 'x-agentdeck-token': 'hook-token' })).status).toBe(403);
    const issued = await post('/api/operator/bootstrap/issue', {}, { 'x-agentdeck-token': 'hook-token' });
    expect(issued.headers.get('cache-control')).toBe('no-store');
    const { ticket } = await issued.json() as { ticket: string };
    expect((await post('/api/operator/bootstrap/claim', { ticket })).status).toBe(403);
    expect((await post('/api/operator/bootstrap/claim', { ticket }, { origin: 'http://evil.example' })).status).toBe(403);
    const claimed = await post('/api/operator/bootstrap/claim', { ticket }, { origin: server.url });
    expect(credentials.verify((await claimed.json() as { token: string }).token)).toBe(true);
    expect((await post('/api/operator/bootstrap/claim', { ticket }, { origin: server.url })).status).toBe(410);
  } finally { server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true }); }
}, 10_000);

it('exposes secret questions only to a capable authenticated client and never echoes answers', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-managed-secret-'));
  const credentials = new OperatorCredentials(directory);
  const token = credentials.issue();
  const bus = new Bus({ mode: 'live' });
  const { SharedSessions } = await import('../codex/shared-sessions.js');
  const { chmodSync, writeFileSync } = await import('node:fs');
  const executable = join(directory, 'codex');
  const id = '018fedcb-1234-7890-abcd-0123456789ab';
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME,userAgent:'Codex 0.171.0-alpha.13.2'}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'q',method:'item/tool/requestUserInput',params:{threadId:'${id}',turnId:'turn',itemId:'item',isBlocking:true,questions:[{id:'secret',header:'Sensitive',question:'private-question',isSecret:true,isOther:true,options:null}]}});}
if(m.id==='q'){send({method:'serverRequest/resolved',params:{threadId:'${id}',requestId:'q'}});send({method:'turn/completed',params:{threadId:'${id}',turn:{id:'turn',status:'completed'}}});}
});`);
  chmodSync(executable, 0o700);
  const sessions = new SharedSessions(executable, directory);
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, operatorCredentials: credentials, sharedSessions: sessions }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  const ws = new WebSocket(`ws://${new URL(server.url).host}/managed/ws`, { origin: server.url });
  const snapshots: any[] = [];
  try {
    ws.on('message', data => snapshots.push(JSON.parse(data.toString())));
    await new Promise<void>(resolve => ws.once('open', () => resolve()));
    ws.send(JSON.stringify({ type:'authenticate', token, supportsInput:true }));
    await new Promise<void>(resolve => ws.once('message', () => resolve()));
    const post = (path: string, body: unknown, includeToken = true) => fetch(`${server.url}${path}`, { method:'POST', headers:{'content-type':'application/json',origin:server.url,...(includeToken ? {'x-agentmast-operator-token':token} : {})},body:JSON.stringify(body) });
    await sessions.create('/tmp');
    await sessions.send(id, 'start');
    await vi.waitFor(() => expect(snapshots.at(-1)?.inputs).toHaveLength(1));
    const input = snapshots.at(-1).inputs[0];
    expect(input.questions[0]).toMatchObject({ question:'private-question', isSecret:true });
    const nonBrowser = await fetch(`${server.url}/api/managed/state`, { headers:{'x-agentmast-operator-token':token} });
    expect(await nonBrowser.text()).not.toContain('private-question');
    expect((await post(`/api/managed/threads/${id}/questions/${input.id}`,{answers:{secret:'synthetic-secret'}},false)).status).toBe(403);
    const response = await post(`/api/managed/threads/${id}/questions/${input.id}`,{answers:{secret:'synthetic-secret'}});
    expect(response.status).toBe(202);
    expect(await response.text()).not.toContain('synthetic-secret');
    await vi.waitFor(() => expect(snapshots.at(-1)?.inputs).toHaveLength(0));
    expect(JSON.stringify(snapshots)).not.toContain('synthetic-secret');
    const publicState = await (await fetch(`${server.url}/api/state`)).text();
    expect(publicState).not.toContain('private-question');
    expect(publicState).not.toContain('synthetic-secret');
  } finally { ws.terminate(); await sessions.close(); server.close(); bus.reset(); rmSync(directory,{recursive:true,force:true}); }
}, 15_000);

it('does not publish content from a transcript watcher established before a thread becomes managed', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-managed-transcript-'));
  const credentials = new OperatorCredentials(directory);
  const token = credentials.issue();
  const bus = new Bus({ mode:'live' });
  const { SharedSessions } = await import('../codex/shared-sessions.js');
  const { chmodSync, writeFileSync, appendFileSync } = await import('node:fs');
  const executable = join(directory, 'codex');
  const transcript = join(directory, 'transcript.jsonl');
  const id = '018fedcb-1234-7890-abcd-0123456789ab';
  writeFileSync(transcript, '');
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME}});if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});});`);
  chmodSync(executable, 0o700);
  const sessions = new SharedSessions(executable, directory);
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, token:'hook-token', operatorCredentials:credentials, sharedSessions:sessions }); }
  catch (error) { rmSync(directory,{recursive:true,force:true}); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  try {
    const hook = await fetch(`${server.url}/api/events`, { method:'POST', headers:{'content-type':'application/json','x-agentdeck-token':'hook-token'},body:JSON.stringify({sessionId:id,kind:'codex',type:'session_start',transcriptPath:transcript}) });
    expect(hook.status).toBe(202);
    await sessions.create('/tmp');
    const line = { type:'response_item',payload:{type:'message',role:'assistant',status:'completed',phase:'final_answer',content:[{type:'output_text',text:'private-secret-answer'}]} };
    appendFileSync(transcript, JSON.stringify(line)+'\n');
    await new Promise(resolve => setTimeout(resolve, 1300));
    expect(JSON.stringify(bus.snapshot())).not.toContain('private-secret-answer');
  } finally { await sessions.close(); server.close(); bus.reset(); rmSync(directory,{recursive:true,force:true}); }
}, 15_000);


it('shows proxied approvals only to an authenticated operator and arbitrates web against terminal', async ({ skip }) => {
  const { ProxyTelegramSessions } = await import('../codex/proxy-telegram-sessions.js');
  const { SharedSessions } = await import('../codex/shared-sessions.js');
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-proxy-web-'));
  const credentials = new OperatorCredentials(directory);
  const credential = credentials.issue();
  const bus = new Bus({ mode: 'live' });
  const proxy = new ProxyTelegramSessions();
  const legacy = new SharedSessions();
  const upstream = vi.fn((_message: string) => true);
  const connection: import('../codex/proxy-transport.js').ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  proxy.attach(connection);
  const receive = (direction: 'client' | 'upstream', msg: unknown) => connection.onMessage?.(direction, Buffer.from(JSON.stringify(msg)), false);
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, token: 'hook-token', operatorCredentials: credentials, sharedSessions: legacy, proxySessions: proxy }); }
  catch (error) { connection.onClose?.(); rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  let socket: WebSocket | undefined;
  try {
    receive('client', { id: 1, method: 'thread/start', params: { cwd: '/private/project' } });
    receive('upstream', { id: 1, result: { thread: { id: 'owned-thread', cwd: '/private/project' } } });
    receive('upstream', { id: 50, method: 'item/commandExecution/requestApproval', params: { threadId: 'owned-thread', turnId: 'turn', itemId: 'item', kind: 'command', command: 'printf private', cwd: '/private/project', availableDecisions: ['accept', 'decline'] } });
    const redacted = await (await fetch(`${server.url}/api/state`, { headers: { origin: server.url } })).text();
    expect(redacted).toContain('Managed Codex');
    expect(redacted).not.toContain('/private/project');
    expect(redacted).not.toContain('printf private');
    expect((await fetch(`${server.url}/api/managed/state`, { headers: { origin: server.url } })).status).toBe(403);
    const headers = { origin: server.url, 'x-agentmast-operator-token': credential };
    const snapshot = await (await fetch(`${server.url}/api/managed/state`, { headers })).json() as { approvals: Array<{ id: string; contextHash: string }> };
    expect(snapshot.approvals).toHaveLength(1);
    socket = new WebSocket(server.url.replace('http:', 'ws:') + '/managed/ws', { origin: server.url });
    await new Promise<void>(resolve => socket!.once('open', () => resolve()));
    const ready = new Promise<void>(resolve => socket!.once('message', () => resolve()));
    socket.send(JSON.stringify({ type: 'authenticate', token: credential, supportsApprovals: true }));
    await ready;
    const approval = snapshot.approvals[0];
    const decision = await fetch(`${server.url}/api/managed/threads/owned-thread/approvals/${approval.id}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'accept', contextHash: approval.contextHash }) });
    expect(decision.status).toBe(202);
    receive('client', { id: 50, result: { decision: 'decline' } });
    expect(upstream).toHaveBeenCalledOnce();
    expect(JSON.parse(upstream.mock.calls[0][0]).result.decision).toBe('accept');
  } finally {
    socket?.terminate(); connection.onClose?.(); server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true });
  }
}, 10_000);

it('redacts all live approvals and questions until the websocket is authenticated', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-live-auth-'));
  const credentials = new OperatorCredentials(directory); const token = credentials.issue(); const bus = new Bus({ mode: 'live' });
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, operatorCredentials: credentials }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  const socket = new WebSocket(server.url.replace('http:', 'ws:') + '/ws', { origin: server.url });
  const messages: any[] = [];
  try {
    socket.on('message', data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>(resolve => socket.once('open', () => resolve()));
    await vi.waitFor(() => expect(messages.some(message => message.type === 'snapshot')).toBe(true));
    bus.ingest({ sessionId: 'session', kind: 'claude-code', ts: Date.now(), type: 'session_start', title: 'private-title', cwd: '/private/project' });
    const decision = bus.requestApproval({ id: 'approval', sessionId: 'session', origin: 'claude-code', risk: 'unrated', summary: 'private-summary', detail: { tool: 'Bash', command: 'private-command' } });
    const input = server.inputs.create('session', [{ header: 'private-header', question: 'private-question', options: [], multiSelect: false }], 30_000);
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(JSON.stringify(messages)).not.toContain('private-');
    const publicState = await (await fetch(`${server.url}/api/state`, { headers: { origin: server.url } })).text();
    expect(publicState).not.toContain('private-');
    const post = (credential?: string) => fetch(`${server.url}/api/approvals/approval/decide`, { method: 'POST', headers: { origin: server.url, 'content-type': 'application/json', ...(credential ? { 'x-agentmast-operator-token': credential } : {}) }, body: JSON.stringify({ action: 'approve' }) });
    expect((await post()).status).toBe(403);
    socket.send(JSON.stringify({ type: 'decide', decision: { approvalId: 'approval', action: 'approve' } }));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(bus.getApproval('approval')).toBeDefined();
    socket.send(JSON.stringify({ type: 'hello', role: 'web', supportsInput: true, operatorToken: token }));
    await vi.waitFor(() => expect(messages.some(message => message.type === 'snapshot' && message.approvals?.[0]?.summary === 'private-summary' && message.inputRequests?.[0]?.questions?.[0]?.question === 'private-question')).toBe(true));
    expect((await post(token)).status).toBe(200);
    expect((await decision).action).toBe('approve');
    socket.send(JSON.stringify({ type: 'answer_input', id: input.request.id, answers: ['answer'] }));
    expect(await input.result).toEqual(['answer']);
  } finally { socket.terminate(); server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true }); }
}, 10_000);

it('reports authorized: false when a stale operatorToken is sent in hello and authorized: true once valid', async ({ skip }) => {
  const directory = mkdtempSync(join(tmpdir(), 'agentmast-stale-auth-'));
  const credentials = new OperatorCredentials(directory); const token = credentials.issue(); const bus = new Bus({ mode: 'live' });
  let server: Awaited<ReturnType<typeof startServer>>;
  try { server = await startServer({ bus, port: 0, operatorCredentials: credentials }); }
  catch (error) { rmSync(directory, { recursive: true, force: true }); if ((error as NodeJS.ErrnoException).code === 'EPERM') return skip(); throw error; }
  const socket = new WebSocket(server.url.replace('http:', 'ws:') + '/ws', { origin: server.url });
  const messages: any[] = [];
  try {
    socket.on('message', data => messages.push(JSON.parse(data.toString())));
    await new Promise<void>(resolve => socket.once('open', () => resolve()));
    await vi.waitFor(() => expect(messages.some(message => message.type === 'snapshot' && message.authorized === false)).toBe(true));
    const countBefore = messages.length;
    socket.send(JSON.stringify({ type: 'hello', role: 'web', supportsInput: true, operatorToken: 'stale-token' }));
    await vi.waitFor(() => expect(messages.slice(countBefore).some(message => message.type === 'snapshot' && message.authorized === false && message.authRejected === true)).toBe(true));
    socket.send(JSON.stringify({ type: 'hello', role: 'web', supportsInput: true, operatorToken: token }));
    await vi.waitFor(() => expect(messages.some(message => message.type === 'snapshot' && message.authorized === true)).toBe(true));
  } finally { socket.terminate(); server.close(); bus.reset(); rmSync(directory, { recursive: true, force: true }); }
}, 10_000);
