import { describe, expect, it } from 'vitest';
import { reduceSession, type AgentEvent, type Session } from '@agentdeck/shared';
import { CODEX_HOOKS, normalizeCodexHook } from './codex-hooks.js';
import { nativeApproval, nativePermissionOutput } from './native-approval.js';

function event(name: keyof typeof CODEX_HOOKS, options = {}, ts = 42) {
  return normalizeCodexHook(CODEX_HOOKS[name].argument, {
    hook_event_name: name,
    session_id: 'sample-codex-session',
    cwd: '/workspace/project',
    transcript_path: '/private/transcript.jsonl',
    ...options,
  }, ts);
}

describe('Codex native hook payloads', () => {
  it('updates the dashboard through a complete session', () => {
    const sequence = [
      event('SessionStart', { source: 'startup' }),
      event('UserPromptSubmit', { prompt: 'test prompt' }),
      event('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'printf hello' } }),
      event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'printf hello', description: 'test request' } }),
      event('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'printf hello' }, tool_response: { text: 'tool output' } }),
      event('Stop'),
      event('SessionEnd', { reason: 'other' }),
    ];
    const sessions = sequence.reduce<Session[]>((history, input) => [...history, reduceSession(history.at(-1), input!)], []);
    expect(sessions.map(session => session.status)).toEqual([
      'idle', 'running', 'running', 'waiting_terminal', 'running', 'waiting_input', 'done',
    ]);
    expect(sessions[3].lastAction).toBe('Bash: printf hello');
    expect(sessions.at(-1)).toMatchObject({ kind: 'codex', title: 'project', cwd: '/workspace/project' });
    expect(JSON.stringify(sequence)).not.toMatch(/test prompt|test request|tool output|transcript\.jsonl/);
  });

  it('keeps a compacting turn active and records an interruption', () => {
    expect(event('SessionStart', { source: 'compact' })).toBeUndefined();
    const active = reduceSession(undefined, event('UserPromptSubmit')!);
    const interrupted = reduceSession(active, event('Interrupt')!);
    expect(interrupted).toMatchObject({ status: 'waiting_input', lastAction: 'Turn interrupted' });
  });

  it('shows native approval even when the daemon missed the turn start', () => {
    const incoming = event('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'printf hello' } }) as AgentEvent;
    expect(reduceSession(undefined, incoming)).toMatchObject({ status: 'waiting_terminal', lastAction: 'Bash: printf hello' });
  });

  it('only includes a file preview for apply_patch, never the patch content', () => {
    expect(event('PreToolUse', {
      tool_name: 'apply_patch',
      tool_input: { command: '*** Begin Patch\n*** Update File: test.ts\n+private content\n*** End Patch' },
    })?.tool).toEqual({ name: 'Edit', input: { file_path: 'test.ts' } });
    expect(normalizeCodexHook('stop', { hook_event_name: 'SessionEnd', session_id: 'test' })).toBeUndefined();
  });
});

describe('Codex web approvals', () => {
  it('preserves the complete command and information needed to review it', () => {
    const command = 'printf ' + 'x'.repeat(700);
    const tool_input = { command, description: 'Read-only check', cwd: '/workspace/project' };
    const incoming = event('PermissionRequest', { tool_name: 'Bash', tool_input })!;
    const approval = nativeApproval(incoming, { tool_name: 'Bash', tool_input });
    expect(approval).toMatchObject({
      origin: 'codex', risk: 'unrated',
      detail: { tool: 'Bash', command, description: 'Read-only check', context: JSON.stringify({ cwd: '/workspace/project' }, null, 2) },
    });
    expect(nativeApproval(incoming, { tool_name: 'Bash', tool_input: { command: 'a'.repeat(40_000) } })).toBeUndefined();
    expect(nativeApproval(incoming, { tool_name: 'Bash', tool_input: {} })).toBeUndefined();
  });

  it.each([
    ['approve', undefined, { behavior: 'allow' }],
    ['reject', undefined, { behavior: 'deny', message: 'Rejected in AgentMast.' }],
    ['reply', ' Please use a read-only tool ', { behavior: 'deny', message: 'Please use a read-only tool' }],
  ])('translates %s to the native hook decision', (action, text, decision) => {
    for (const by of ['web', 'telegram']) {
      expect(nativePermissionOutput({ approvalId: 'approval', by, action, text }))
        .toEqual({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
    }
  });

  it('declines to decide on fallback, cancellation, malformed or non-Web results', () => {
    for (const [by, action] of [['web', 'defer'], ['timeout', 'approve'], ['session_end', 'reject'], ['cancelled', 'reject'], ['web', 'reply']]) {
      expect(nativePermissionOutput({ approvalId: 'approval', by, action })).toBeUndefined();
    }
    expect(nativePermissionOutput({ by: 'web', action: 'approve' })).toBeUndefined();
  });
});
