import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import WebSocket from 'ws';
import { expect, it } from 'vitest';
import { BridgeProcess } from './bridge-process.js';
import { ProxyTelegramSessions } from './proxy-telegram-sessions.js';

async function canListen(): Promise<boolean> {
  const server = createServer();
  return new Promise(resolve => {
    server.once('error', () => resolve(false));
    server.listen(0, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

it('owns an authenticated backend and forwards a terminal approval only once', async ({ skip }) => {
  if (!await canListen()) return skip();
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-bridge-'));
  const executable = join(dir, 'codex');
  const ws = createRequire(import.meta.url).resolve('ws');
  writeFileSync(executable, `#!${process.execPath}\nconst {WebSocketServer}=require(${JSON.stringify(ws)});const crypto=require('node:crypto');const hash=process.argv[process.argv.indexOf('--ws-token-sha256')+1];const wss=new WebSocketServer({host:'127.0.0.1',port:0,verifyClient:({req})=>crypto.createHash('sha256').update((req.headers.authorization||'').replace(/^Bearer /,'')).digest('hex')===hash});wss.on('listening',()=>console.log('listening on: ws://127.0.0.1:'+wss.address().port));wss.on('connection',socket=>{socket.on('message',data=>{const m=JSON.parse(data);if(m.method==='initialize')socket.send(JSON.stringify({id:m.id,result:{ok:true}}));else if(m.method==='simulate')socket.send(JSON.stringify({id:51,method:'item/commandExecution/requestApproval',params:{threadId:'thread',turnId:'turn',itemId:'item',kind:'command',command:'pwd',cwd:'/workspace',availableDecisions:['accept','decline']}}));else if(m.id===51)socket.send(JSON.stringify({method:'serverRequest/resolved',params:{threadId:'thread',requestId:51}}));});});`, { mode: 0o700 });
  let bridge: BridgeProcess | undefined;
  let client: WebSocket | undefined;
  try {
    const sessions = new ProxyTelegramSessions();
    bridge = await BridgeProcess.start(sessions, executable);
    client = new WebSocket(bridge.url, { headers: { Authorization: `Bearer ${bridge.token}` } });
    await once(client, 'open');
    let message = once(client, 'message');
    client.send(JSON.stringify({ id: 1, method: 'initialize' }));
    expect(JSON.parse(String((await message)[0])).result).toEqual({ ok: true });
    message = once(client, 'message');
    client.send(JSON.stringify({ method: 'simulate' }));
    expect(JSON.parse(String((await message)[0])).id).toBe(51);
    expect(sessions.snapshot().approvals).toHaveLength(1);
    message = once(client, 'message');
    client.send(JSON.stringify({ id: 51, result: { decision: 'accept' } }));
    expect(JSON.parse(String((await message)[0])).method).toBe('serverRequest/resolved');
    expect(sessions.snapshot().approvals).toHaveLength(0);
  } finally { client?.terminate(); await bridge?.close(); rmSync(dir, { recursive: true, force: true }); }
}, 15_000);

it.skipIf(process.env.AGENTMAST_REAL_CODEX_TEST !== '1')('connects to the installed Codex app-server with an isolated home', async ({ skip }) => {
  if (!await canListen()) return skip();
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-real-codex-'));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  let bridge: BridgeProcess | undefined;
  let client: WebSocket | undefined;
  try {
    bridge = await BridgeProcess.start(new ProxyTelegramSessions());
    client = new WebSocket(bridge.url, { headers: { Authorization: `Bearer ${bridge.token}` } });
    await once(client, 'open');
    const response = once(client, 'message');
    client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agentmast-test', version: '0.0.0' }, capabilities: null } }));
    expect(JSON.parse(String((await response)[0])).id).toBe(1);
  } finally {
    client?.terminate(); await bridge?.close();
    if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
