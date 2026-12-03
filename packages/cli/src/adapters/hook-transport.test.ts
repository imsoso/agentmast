import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';

const paths = vi.hoisted(() => [] as string[]);
const reply = vi.hoisted(() => ({ status: 204, body: '' }));
vi.mock('../local-state.js', () => ({ readDaemonPort: () => 1234, readToken: () => 'test-token' }));
vi.mock('node:http', () => ({
  request: (options: { path: string }, callback: (response: EventEmitter & { setEncoding: () => void; statusCode: number }) => void) => {
    paths.push(options.path);
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = () => queueMicrotask(() => {
      const response = Object.assign(new EventEmitter(), { setEncoding: () => {}, statusCode: reply.status });
      callback(response);
      if (reply.body) response.emit('data', reply.body);
      response.emit('end');
      req.emit('close');
    });
    return req;
  },
}));

import { runHook } from './hook-transport.js';

afterEach(() => { vi.restoreAllMocks(); paths.length = 0; reply.status = 204; reply.body = ''; });

it('lets Codex review its own permission request without waiting for a remote decision', async () => {
  const payload = { hook_event_name: 'PermissionRequest', session_id: 'fixture', turn_id: 'turn', tool_name: 'Bash', tool_input: { command: 'fixture' } };
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as typeof process.stdin);
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await runHook(['codex', 'permission-request', 'web-approval']);
  expect(paths).toEqual(['/api/events']);
  expect(output).not.toHaveBeenCalled();
});

it('returns the explicit remote decision to Claude Code for the current permission request', async () => {
  const payload = { hook_event_name: 'PermissionRequest', session_id: 'fixture', tool_name: 'Bash', tool_input: { command: 'fixture' } };
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as typeof process.stdin);
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  reply.status = 200;
  reply.body = JSON.stringify({ approvalId: 'id', by: 'web', action: 'approve' });
  await runHook(['permission-request', '--agentdeck-hook']);
  expect(paths).toEqual(['/api/approvals']);
  expect(JSON.parse(String(output.mock.calls[0][0]))).toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
});

it('leaves Claude interactive tools to their structured native flow', async () => {
  const payload = { hook_event_name: 'PermissionRequest', session_id: 'fixture', tool_name: 'ExitPlanMode', tool_input: {} };
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([Buffer.from(JSON.stringify(payload))]) as typeof process.stdin);
  const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  await runHook(['permission-request', '--agentdeck-hook']);
  expect(paths).toEqual(['/api/events']);
  expect(output).not.toHaveBeenCalled();
});
