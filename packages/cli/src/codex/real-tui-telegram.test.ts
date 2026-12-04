import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bot } from 'grammy';
import { expect, it, vi } from 'vitest';
import { BridgeProcess } from './bridge-process.js';
import { ProxyTelegramSessions } from './proxy-telegram-sessions.js';
import { installManagedCodexTelegram } from '../telegram/managed-codex.js';

// Opt-in: real installed Codex app-server and native TUI, synthetic model and Telegram API.
it.skipIf(process.env.AGENTMAST_REAL_CODEX_TEST !== '1').each(['prefix', 'permission'] as const)('routes a native TUI %s approval through a Telegram callback', async mode => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agentmast-real-tui-')));
  const home = join(root, 'home'), work = join(root, 'work');
  mkdirSync(home); mkdirSync(work);
  let calls = 0;
  const model = createServer((req, res) => {
    let body = ''; req.on('data', part => { body += part; }); req.on('end', () => {
      let titleRequest = false;
      try { titleRequest = JSON.parse(JSON.parse(body).client_metadata?.['x-codex-turn-metadata'] ?? '{}').thread_source === 'thread_title'; } catch { /* treat as main request */ }
      if (!titleRequest) calls++;
      res.writeHead(200, { 'content-type':'text/event-stream' });
      const send = (item: unknown) => res.write(`data: ${JSON.stringify(item)}\n\n`);
      send({ type:'response.created', response:{ id:`r${calls}` } });
      if (titleRequest) send({ type:'response.output_item.done', item:{ type:'message', role:'assistant', id:'title', content:[{type:'output_text',text:'Test approval'}] } });
      else if (calls === 1 && mode === 'permission') send({ type:'response.output_item.done', item:{ type:'function_call', call_id:'call1', name:'request_permissions', arguments:JSON.stringify({permissions:{file_system:{write:[work]}}}) } });
      else if (calls === 1 || (calls === 2 && mode === 'permission')) send({ type:'response.output_item.done', item:{ type:'function_call', call_id:`call${calls}`, name:'exec_command', arguments:JSON.stringify(mode === 'permission' ? {cmd:`touch ${join(work,'marker')}`} : { cmd:`touch ${join(work,'marker')}`, sandbox_permissions:'require_escalated', justification:'isolated approval test', prefix_rule:['touch',join(work,'marker')] }) } });
      else send({ type:'response.output_item.done', item:{ type:'message', role:'assistant', id:`m${calls}`, content:[{ type:'output_text', text:'done' }] } });
      send({ type:'response.completed', response:{ id:`r${calls}`, usage:{ input_tokens:1, output_tokens:1, total_tokens:2 } } }); res.end();
    });
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('Missing mock model port');
  writeFileSync(join(home, 'config.toml'), `model = "gpt-5.4"\nmodel_provider = "mock"\n[features]\nrequest_permissions_tool = true\n[model_providers.mock]\nname = "mock"\nbase_url = "http://127.0.0.1:${address.port}/v1"\nwire_api = "responses"\nenv_key = "AGENTMAST_FAKE_KEY"\n[projects.${JSON.stringify(work)}]\ntrust_level = "trusted"\n`);
  const previousHome = process.env.CODEX_HOME, previousKey = process.env.AGENTMAST_FAKE_KEY;
  process.env.CODEX_HOME = home; process.env.AGENTMAST_FAKE_KEY = 'synthetic';
  const bot = new Bot('123456:test', { botInfo:{ id:11, is_bot:true, first_name:'Fixture', username:'FixtureBot', can_join_groups:true, can_read_all_group_messages:false, supports_inline_queries:false, can_connect_to_business:false, has_main_web_app:false, supports_guest_queries:false, needs_location:false, has_topics_enabled:false, can_manage_bots:false, supports_join_request_queries:false } as never });
  const sent: Array<{ text: string; markup: unknown; id: number }> = [];
  bot.api.config.use(async (_next, method, args) => {
    if (method === 'sendMessage') { const a = args as Record<string, unknown>; const id=100+sent.length; sent.push({text:String(a.text),markup:a.reply_markup,id}); return {ok:true,result:{message_id:id,date:1,chat:{id:41,type:'private'}} as never}; }
    return {ok:true,result:true as never};
  });
  const sessions = new ProxyTelegramSessions();
  const telegram = installManagedCodexTelegram(bot, 41, sessions, () => {}); telegram.setAvailable(true);
  let bridge: BridgeProcess | undefined, terminal: ChildProcess | undefined;
  const output: Buffer[] = [];
  try {
    bridge = await BridgeProcess.start(sessions);
    const python = `import os,pty,sys,select,signal,fcntl,termios,struct\npid,fd=pty.fork()\nif pid==0:\n os.execvp(sys.argv[1],sys.argv[1:])\nfcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',40,120,0,0))\ndef stop(*_):\n try: os.kill(pid,signal.SIGTERM)\n except ProcessLookupError: pass\n sys.exit(0)\nsignal.signal(signal.SIGTERM,stop)\nwhile True:\n try:\n  r,_,_=select.select([fd],[],[],1)\n  if r:\n   data=os.read(fd,65536)\n   if not data: break\n   os.write(1,data)\n   if b'\\x1b]10;?' in data: os.write(fd,b'\\x1b]10;rgb:ffff/ffff/ffff\\x1b\\\\')\n   if b'\\x1b]11;?' in data: os.write(fd,b'\\x1b]11;rgb:0000/0000/0000\\x1b\\\\')\n  if os.waitpid(pid,os.WNOHANG)[0]: break\n except (OSError,ChildProcessError): break\n`;
    terminal = spawn('python3', ['-u','-c',python,'codex','--remote',bridge.url,'--remote-auth-token-env','AGENTMAST_TEST_TOKEN','--cd',work,'-a','on-request','-s','read-only','Run the test command'], { env:{...process.env,TERM:'xterm-256color',AGENTMAST_TEST_TOKEN:bridge.token}, stdio:['ignore','pipe','pipe'] });
    terminal.stdout?.on('data', chunk => { if (output.reduce((n,b) => n+b.length,0) < 100_000) output.push(chunk); }); terminal.stderr?.resume();
    try { await vi.waitFor(() => expect(sent.some(message => message.text.includes(mode === 'prefix' ? 'touch ' : 'Codex permission request'))).toBe(true), {timeout:20_000,interval:100}); }
    catch { throw new Error(`TUI did not request approval: ${Buffer.concat(output).toString('utf8').replace(/\x1b\[[0-9;?]*[a-zA-Z]/g,'').slice(-3000)}`); }
    const message = sent.find(value => value.text.includes(mode === 'prefix' ? 'touch ' : 'Codex permission request'))!;
    const approval = sessions.snapshot().approvals[0];
    expect(message.text).toContain(work);
    let callbackMessage = message;
    if (mode === 'permission') {
      await bot.handleUpdate({ update_id:1, message:{message_id:200,date:1,chat:{id:41,type:'private',first_name:'Fixture'},from:{id:41,is_bot:false,first_name:'Fixture'},text:'1',reply_to_message:{message_id:message.id,date:1,chat:{id:41,type:'private',first_name:'Fixture'},from:{id:11,is_bot:true,first_name:'Fixture'},text:'Permission',reply_to_message:undefined}} });
      callbackMessage = sent.at(-1)!;
      expect(JSON.stringify(callbackMessage.markup)).toContain('Grant for this session');
    } else expect(JSON.stringify(message.markup)).toContain('Allow similar persistently');
    await bot.handleUpdate({ update_id:2, callback_query:{ id:'2', chat_instance:'test', from:{id:41,is_bot:false,first_name:'Fixture'}, data:`mc:${approval.id}:${mode === 'prefix' ? 'prefix' : 'grantSession'}`, message:{message_id:callbackMessage.id,date:1,chat:{id:41,type:'private',first_name:'Fixture'},from:{id:11,is_bot:true,first_name:'Fixture'},text:'Approval'} } });
    try { await vi.waitFor(() => expect(existsSync(join(work,'marker'))).toBe(true), {timeout:15_000,interval:100}); }
    catch { throw new Error(`TUI did not complete (model calls ${calls}, approvals ${sessions.snapshot().approvals.length})`); }
    await vi.waitFor(() => expect(sessions.snapshot().approvals).toHaveLength(0), {timeout:10_000,interval:100});
    if (mode === 'prefix') expect(existsSync(join(home,'rules','default.rules'))).toBe(true);
    expect(Buffer.concat(output).length).toBeGreaterThan(0);
  } finally {
    telegram.dispose();
    if (terminal && terminal.exitCode === null) { terminal.kill('SIGTERM'); await Promise.race([once(terminal,'exit'),new Promise(resolve => setTimeout(resolve,2000))]); }
    await bridge?.close(); await new Promise<void>(resolve => model.close(() => resolve()));
    if (previousHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME=previousHome;
    if (previousKey === undefined) delete process.env.AGENTMAST_FAKE_KEY; else process.env.AGENTMAST_FAKE_KEY=previousKey;
    rmSync(root, {recursive:true,force:true});
  }
}, 45_000);
