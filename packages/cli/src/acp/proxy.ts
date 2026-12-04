import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { HOOK_APPROVAL_WAIT_MS } from '../approval-limits.js';
import { readDaemonPort, readToken } from '../local-state.js';
import { parseAcpApproval, type AcpApproval } from './approval-context.js';

type Id = string | number;
type Pending = { view: AcpApproval; settled: boolean; remoteEnabled: boolean; cancel: () => void };
type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is Id => typeof value === 'string' && value.length > 0 && value.length <= 512 || typeof value === 'number' && Number.isSafeInteger(value);
const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function readFlag(args: string[], names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (names.includes(arg) && i + 1 < args.length) return args[i + 1];
    for (const name of names) {
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    }
  }
}

function resolveTranscriptPath(command: string[], sessionId: string): string | undefined {
  if (!UUID.test(sessionId)) return;
  const args = command.slice(1);
  const geminiFlag = readFlag(args, ['--gemini-dir', '--gemini_dir']);
  const appDataFlag = readFlag(args, ['--app-data-dir', '--app_data_dir']);
  if (!geminiFlag && !appDataFlag) {
    const idePath = join(homedir(), '.gemini', 'antigravity', 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
    if (existsSync(idePath)) return idePath;
    return join(homedir(), '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
  }
  const geminiDir = geminiFlag ? resolve(process.cwd(), geminiFlag) : join(homedir(), '.gemini');
  const appDataDir = appDataFlag ?? 'antigravity-cli';
  const baseDir = isAbsolute(appDataDir) ? appDataDir : join(geminiDir, appDataDir);
  return join(baseDir, 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
}

/** The daemon only sees complete context and returns an action, never an ACP option ID. */
function remoteDecision(view: AcpApproval, done: (action: string | undefined) => void): () => void {
  let req: ReturnType<typeof request> | undefined;
  try {
    const body = JSON.stringify({sessionId:view.sessionId,cwd:view.cwd,origin:'antigravity',summary:'Antigravity permission request',detail:{tool:view.kind,description:view.title,context:view.detail}});
    req = request({host:'127.0.0.1',port:readDaemonPort(),path:'/api/approvals',method:'POST',agent:false,signal:AbortSignal.timeout(HOOK_APPROVAL_WAIT_MS),headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),'x-agentdeck-token':readToken()}}, res => {
      let data = ''; res.setEncoding('utf8');
      res.on('data', chunk => { data += chunk; if (data.length > 16_384) res.destroy(); });
      res.once('end', () => {
        try {
          const result: unknown = JSON.parse(data);
          done(res.statusCode === 200 && object(result) && typeof result.approvalId === 'string'
            && (result.by === 'web' || result.by === 'telegram') && (result.action === 'approve' || result.action === 'reject') ? result.action : undefined);
        } catch { done(undefined); }
      });
    });
    const timer = setTimeout(() => req?.destroy(), 300);
    req.once('socket', socket => socket.once('connect', () => clearTimeout(timer)));
    req.once('close', () => clearTimeout(timer));
    req.once('error', () => done(undefined));
    req.end(body);
  } catch { done(undefined); }
  return () => req?.destroy();
}

function postEvent(event: Json): Promise<void> {
  return new Promise(resolve => {
    try {
      const body = JSON.stringify(event);
      const req = request({host:'127.0.0.1',port:readDaemonPort(),path:'/api/events',method:'POST',agent:false,signal:AbortSignal.timeout(1000),headers:{'content-type':'application/json','content-length':Buffer.byteLength(body),'x-agentdeck-token':readToken()}}, res => { res.resume(); res.once('end',resolve); res.once('close',resolve); });
      req.once('error', () => resolve()); req.once('close',resolve); req.end(body);
    } catch { resolve(); }
  });
}

/** Line-preserving ACP bridge; only complete single-use approvals enter the remote channel. */
export function runAcpProxy(args: string[]): Promise<number> {
  const command = args.length ? args : ['agy','acp'];
  const child = spawn(command[0], command.slice(1), {stdio:['pipe','pipe','inherit']});
  child.stdin.on('error', () => { /* a stopped agent cannot accept further input */ });
  const pending = new Map<string, Pending>();
  const calls = new Map<string, Json>();
  const sessionRequests = new Map<string, { cwd: string; sessionId?: string }>();
  const directories = new Map<string, string>();
  const turns = new Map<string, string>();
  let eventQueue = Promise.resolve(), queuedEvents = 0;
  const event = (sessionId: string, type: string, extra: Json = {}) => {
    if (queuedEvents >= 128) return;
    queuedEvents++;
    const transcriptPath = resolveTranscriptPath(command, sessionId);
    eventQueue = eventQueue.then(() => postEvent({sessionId,kind:'antigravity',type,ts:Date.now(),...(transcriptPath ? {transcriptPath} : {}),...extra})).finally(() => { queuedEvents--; });
  };
  const key = (value: Id) => JSON.stringify(value);
  const callKey = (session: string, call: string) => JSON.stringify([session,call]);
  const write = (stream: NodeJS.WritableStream, line: string) => stream.write(`${line}\n`);
  const input = createInterface({input:process.stdin,crlfDelay:Infinity});
  const output = createInterface({input:child.stdout,crlfDelay:Infinity});
  let closed = false;
  const interrupt = () => child.kill();
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  const close = () => {
    if (closed) return;
    closed = true;
    process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
    for (const sessionId of directories.keys()) event(sessionId, 'session_end');
    for (const entry of pending.values()) entry.cancel();
    pending.clear(); calls.clear(); sessionRequests.clear(); directories.clear(); turns.clear(); input.close(); output.close();
  };
  input.on('line', line => {
    let message: unknown; try { message = JSON.parse(line); } catch { write(child.stdin,line); return; }
    if (object(message)) {
      if (id(message.id) && ['session/new','session/load','session/resume'].includes(String(message.method)) && object(message.params) && typeof message.params.cwd === 'string' && message.params.cwd.length <= 4096 && isAbsolute(message.params.cwd) && !/[\p{Cc}\p{Cf}]/u.test(message.params.cwd) && sessionRequests.size < 128) {
        sessionRequests.set(key(message.id), {cwd:message.params.cwd,...(typeof message.params.sessionId === 'string' ? {sessionId:message.params.sessionId} : {})});
      }
      if (message.method === 'session/prompt' && id(message.id) && object(message.params) && typeof message.params.sessionId === 'string' && directories.has(message.params.sessionId) && turns.size < 128) {
        turns.set(key(message.id), message.params.sessionId);
        event(message.params.sessionId, 'prompt');
      }
      if (message.method === 'session/cancel' && object(message.params) && typeof message.params.sessionId === 'string') {
        if (directories.has(message.params.sessionId)) event(message.params.sessionId, 'interrupt');
        for (const entry of pending.values()) if (entry.view.sessionId === message.params.sessionId && !entry.settled) { entry.remoteEnabled = false; entry.cancel(); }
      }
      if (message.method === undefined && id(message.id) && ('result' in message || 'error' in message)) {
        const entry = pending.get(key(message.id));
        if (entry) { if (!entry.settled) { entry.settled = true; entry.cancel(); write(child.stdin,line); } return; }
      }
    }
    write(child.stdin,line);
  });
  input.on('close', () => { if (!closed) child.stdin.end(); });
  output.on('line', line => {
    let message: unknown; try { message = JSON.parse(line); } catch { write(process.stdout,line); return; }
    if (object(message) && message.method === undefined && id(message.id)) {
      const requested = sessionRequests.get(key(message.id));
      if (requested) {
        sessionRequests.delete(key(message.id));
        if (object(message.result)) {
          const sessionId = typeof message.result.sessionId === 'string' ? message.result.sessionId : requested.sessionId;
          if (sessionId && sessionId.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(sessionId) && directories.size < 128) { directories.set(sessionId,requested.cwd); event(sessionId,'notify',{cwd:requested.cwd,title:basename(requested.cwd),notifyKind:'other',text:'ACP session connected'}); }
        }
      }
      const turn = turns.get(key(message.id));
      if (turn) { turns.delete(key(message.id)); event(turn, message.error ? 'interrupt' : 'stop'); }
    }
    if (object(message) && message.method === 'session/update' && object(message.params) && typeof message.params.sessionId === 'string' && object(message.params.update)) {
      const update = message.params.update;
      if ((update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') && typeof update.toolCallId === 'string') {
        const callId = callKey(message.params.sessionId, update.toolCallId);
        const previous = calls.get(callId) ?? {};
        const changes = Object.fromEntries(Object.entries(update).filter(([name,value]) => name !== 'sessionUpdate' && value !== null && value !== undefined));
        const next = update.sessionUpdate === 'tool_call' ? changes : {...previous,...changes};
        if (Buffer.byteLength(JSON.stringify(next)) <= 16_000) {
          if (!calls.has(callId) && calls.size >= 2048) calls.delete(calls.keys().next().value!);
          calls.set(callId,next);
        } else calls.delete(callId);
        if (JSON.stringify(previous) !== JSON.stringify(next)) for (const entry of pending.values()) {
          if (!entry.settled && entry.view.sessionId === message.params.sessionId && entry.view.toolCallId === update.toolCallId) { entry.remoteEnabled = false; entry.cancel(); }
        }
      }
    }
    if (object(message) && message.method === 'session/request_permission' && id(message.id)) {
      if (pending.has(key(message.id)) || pending.size >= 4096) { child.kill(); return; }
      let params = message.params;
      if (object(params) && typeof params.sessionId === 'string' && object(params.toolCall) && typeof params.toolCall.toolCallId === 'string') {
        const prior = calls.get(callKey(params.sessionId,params.toolCall.toolCallId));
        if (prior) params = {...params,toolCall:{...prior,...Object.fromEntries(Object.entries(params.toolCall).filter(([,value]) => value !== null && value !== undefined))}};
      }
      const view = parseAcpApproval(params, object(params) && typeof params.sessionId === 'string' ? directories.get(params.sessionId) : undefined);
      if (view) {
        const requestId = message.id, requestKey = key(requestId);
        const entry: Pending = {view,settled:false,remoteEnabled:true,cancel:() => {}};
        pending.set(requestKey,entry);
        write(process.stdout,line); // Ensure the original IDE prompt exists before a remote answer.
        entry.cancel = remoteDecision(view, action => {
          if (closed || entry.settled || !entry.remoteEnabled || (action !== 'approve' && action !== 'reject')) return;
          entry.settled = true;
          const optionId = action === 'approve' ? view.allowOnce.id : view.rejectOnce.id;
          write(child.stdin,JSON.stringify({jsonrpc:'2.0',id:requestId,result:{outcome:{outcome:'selected',optionId}}}));
        });
        return;
      }
    }
    write(process.stdout,line);
  });
  const flush = () => Promise.race([eventQueue, new Promise<void>(resolveTimeout => { setTimeout(resolveTimeout, 1500).unref(); })]);
  return new Promise(resolveExit => {
    child.once('error', () => { close(); void flush().then(() => resolveExit(1)); });
    child.once('close', code => { close(); void flush().then(() => resolveExit(code ?? 1)); });
  });
}
