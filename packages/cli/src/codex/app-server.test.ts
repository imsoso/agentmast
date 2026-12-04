import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexAppServer } from './app-server.js';

const dirs: string[] = [];
function fixture(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-codex-'));
  dirs.push(dir);
  const executable = join(dir, 'codex');
  writeFileSync(executable, `#!${process.execPath}\n${body}`);
  chmodSync(executable, 0o700);
  return { executable, codexHome: dir };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const server = `
const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
readline.createInterface({input: process.stdin}).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({id: message.id, result: {codexHome: process.env.CODEX_HOME}});
  if (message.method === 'test') {
    send({method: 'notice', params: {ok: true}});
    send({id: 'server-id', method: 'approval', params: {threadId: 'thread'}});
    send({id: message.id, result: {ok: true}});
  }
  if (message.method === 'cancel-test') {
    send({id: 'cancelled', method: 'approval', params: {threadId: 'thread'}});
    send({method: 'serverRequest/resolved', params: {threadId: 'thread', requestId: 'cancelled'}});
    send({id: message.id, result: {ok: true}});
  }
  if (message.id === 'server-id') send({method: 'answered', params: message.result});
});
`;

describe('Codex app-server transport', () => {
  it('initializes in the requested home, correlates requests and answers once', async () => {
    const client = await CodexAppServer.start(fixture(server));
    const notifications: string[] = [];
    let answer!: () => void;
    const answered = new Promise<void>(resolve => { answer = resolve; });
    client.setHandlers({
      request: req => { expect(req.method).toBe('approval'); client.respond(req.id, { decision: 'decline' }); expect(() => client.respond(req.id, {})).toThrow(); },
      notification: method => { notifications.push(method); if (method === 'answered') answer(); },
    });
    expect(await client.request('test', {})).toEqual({ ok: true });
    await answered;
    expect(notifications).toEqual(['notice', 'answered']);
    client.close();
    await expect(client.request('test', {})).rejects.toThrow('closed');
  });

  it('forgets requests cleared by upstream without accepting a late response', async () => {
    const client = await CodexAppServer.start(fixture(server));
    let cleared = false;
    client.setHandlers({ request: () => {}, notification: method => {
      if (method === 'serverRequest/resolved') { expect(() => client.respond('cancelled', {})).toThrow('Unknown'); cleared = true; }
    } });
    expect(await client.request('cancel-test', {})).toEqual({ ok:true });
    expect(cleared).toBe(true);
    await client.shutdown();
  });

  it('rejects a server that reports a different home', async () => {
    const options = fixture(server.replace('process.env.CODEX_HOME', "'/unexpected'"));
    await expect(CodexAppServer.start(options)).rejects.toThrow('isolated home');
  });

  it('closes on an unhandled server request and rejects pending work', async () => {
    const client = await CodexAppServer.start(fixture(server));
    await expect(client.request('test', {})).rejects.toThrow('Unhandled Codex request');
    client.close();
  });

  it('rejects outstanding requests if the child exits', async () => {
    const client = await CodexAppServer.start(fixture(server.replace("if (message.method === 'test') {", "if (message.method === 'test') { process.exit(1);")));
    await expect(client.request('test', {})).rejects.toThrow('exited');
  });
});

describe('blocking question capability', () => {
  it('enables protocol capabilities from experimental negotiation regardless of release tag', async () => {
    for (const userAgent of ['Codex 0.171.0-alpha.13.2', 'Codex 0.173.0-alpha.4.1', 'Codex 0.180.0']) {
      const serverScript = fixture(server.replace('result: {codexHome: process.env.CODEX_HOME}', `result: {codexHome: process.env.CODEX_HOME, userAgent: ${JSON.stringify(userAgent)}}`));
      const client = await CodexAppServer.start({ ...serverScript, experimental: true });
      expect(client.supportsBlockingQuestions).toBe(true);
      expect(client.supportsPermissionApprovals).toBe(true);
      expect(client.supportsFileApprovals).toBe(true);
      expect(client.supportsExtendedFileApprovals).toBe(true);
      expect(client.supportsPermissionSession).toBe(true);
      await client.shutdown();
      const standard = await CodexAppServer.start({ ...serverScript, experimental: false });
      expect(standard.supportsBlockingQuestions).toBe(false);
      expect(standard.supportsPermissionApprovals).toBe(false);
      expect(standard.supportsFileApprovals).toBe(false);
      expect(standard.supportsExtendedFileApprovals).toBe(false);
      expect(standard.supportsPermissionSession).toBe(false);
      await standard.shutdown();
    }
    const unknown = await CodexAppServer.start({ ...fixture(server), experimental: true });
    expect(unknown.supportsBlockingQuestions).toBe(false);
    expect(unknown.supportsPermissionApprovals).toBe(false);
    expect(unknown.supportsExtendedFileApprovals).toBe(false);
    await unknown.shutdown();
  });
});
