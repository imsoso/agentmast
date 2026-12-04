import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';

async function canListen(): Promise<boolean> {
  const server = createServer();
  return new Promise(resolve => {
    server.once('error', () => resolve(false));
    server.listen(0, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}
function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const done = once(child, 'exit').then(() => {});
  child.kill('SIGTERM');
  return done;
}

it('launches resume in the original directory through an isolated daemon and proxy', async ({ skip }) => {
  if (!await canListen()) return skip();
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-cli-'));
  const state = join(dir, 'state');
  const output = join(dir, 'result.json');
  const executable = join(dir, 'codex');
  const ws = createRequire(import.meta.url).resolve('ws');
  writeFileSync(executable, `#!${process.execPath}\nconst fs=require('node:fs');const crypto=require('node:crypto');const WS=require(${JSON.stringify(ws)});const args=process.argv.slice(2);if(args[0]==='app-server'){const hash=args[args.indexOf('--ws-token-sha256')+1];const server=new WS.WebSocketServer({host:'127.0.0.1',port:0,verifyClient:({req})=>crypto.createHash('sha256').update((req.headers.authorization||'').replace(/^Bearer /,'')).digest('hex')===hash});server.on('listening',()=>console.log('listening on: ws://127.0.0.1:'+server.address().port));server.on('connection',socket=>socket.on('message',data=>{const m=JSON.parse(data);socket.send(JSON.stringify({id:m.id,result:{ok:true}}));}));}else{const url=args[args.indexOf('--remote')+1];const envKey=args[args.indexOf('--remote-auth-token-env')+1];const socket=new WS(url,{headers:{Authorization:'Bearer '+process.env[envKey]}});socket.on('open',()=>socket.send(JSON.stringify({id:1,method:'initialize'})));socket.on('message',data=>{fs.writeFileSync(process.env.AGENTMAST_TEST_OUTPUT,JSON.stringify({cwd:process.cwd(),args,ok:JSON.parse(data).result.ok}));socket.close();});socket.on('close',()=>process.exit(0));socket.on('error',()=>process.exit(2));}`, { mode: 0o700 });
  const entry = fileURLToPath(new URL('../bin.ts', import.meta.url));
  const tsx = createRequire(import.meta.url).resolve('tsx');
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, AGENTDECK_STATE_DIR: state, AGENTMAST_TEST_OUTPUT: output };
  const daemon = spawn(process.execPath, ['--import', tsx, entry, 'up', '--port', '0', '--no-open'], { cwd: dir, env, stdio: 'ignore' });
  try {
    await vi.waitFor(() => expect(existsSync(join(state, 'port'))).toBe(true), { timeout: 10_000 });
    const client = spawn(process.execPath, ['--import', tsx, entry, 'codex', 'resume', '--all'], { cwd: dir, env, stdio: 'ignore' });
    const [code] = await once(client, 'exit');
    expect(code).toBe(0);
    const result = JSON.parse(readFileSync(output, 'utf8'));
    expect(result.cwd).toBe(realpathSync(dir));
    expect(result.ok).toBe(true);
    expect(result.args.slice(-2)).toEqual(['resume', '--all']);
    expect(result.args).toContain('--remote-auth-token-env');
    expect(realpathSync(result.args[result.args.indexOf('--cd') + 1])).toBe(realpathSync(dir));
    const fallback = spawn(process.execPath, ['--import', tsx, entry, 'codex', 'resume', '--cd', dir], { cwd: dir, env: { ...env, PATH: '/usr/bin:/bin', CODEX_APP_RUNTIME_CLI_PATH: executable }, stdio: 'ignore' });
    expect((await once(fallback, 'exit'))[0]).toBe(0);
    const explicit = JSON.parse(readFileSync(output, 'utf8'));
    expect(explicit.args.filter((arg: string) => arg === '--cd')).toHaveLength(1);
    expect(explicit.args.slice(-3)).toEqual(['resume', '--cd', dir]);
  } finally { await stop(daemon); rmSync(dir, { recursive: true, force: true }); }
}, 25_000);
