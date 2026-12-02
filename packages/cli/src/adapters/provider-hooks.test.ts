import { describe, expect, it } from 'vitest';
import { reduceSession, type AgentEvent, type Session } from '@agentdeck/shared';
import { antigravityHookOutput, normalizeAntigravityHook } from './antigravity-hooks.js';
import { nativeApproval, nativePermissionOutput } from './native-approval.js';
import { normalizeZCodeHook, zcodeToolIdentity } from './zcode-hooks.js';

describe('ZCode hooks', () => {
  const envelope = { session_id: 'zc-1', cwd: '/work/zc' };

  it('identifies the session, records tool progress, and waits for the next prompt on Stop', () => {
    const events = [
      normalizeZCodeHook('session-start', { ...envelope, hook_event_name: 'SessionStart' }, 1),
      normalizeZCodeHook('prompt', { ...envelope, hook_event_name: 'UserPromptSubmit', prompt: 'private prompt' }, 2),
      normalizeZCodeHook('pre-tool', { ...envelope, hook_event_name: 'PreToolUse', tool_name: 'Write',
        tool_input: { file_path: 'sample.ts', content: 'private content' } }, 3),
      normalizeZCodeHook('post-tool-failure', { ...envelope, hook_event_name: 'PostToolUseFailure', tool_name: 'Write',
        tool_input: { file_path: 'sample.ts' }, error: 'private error' }, 4),
      normalizeZCodeHook('stop', { ...envelope, hook_event_name: 'Stop', last_assistant_message: 'private response' }, 5),
    ] as AgentEvent[];
    const history = events.reduce<Session[]>((sessions, event) => [...sessions, reduceSession(sessions.at(-1), event)], []);
    expect(history.map(session => session.status)).toEqual(['idle', 'running', 'running', 'running', 'waiting_input']);
    expect(history.at(-1)).toMatchObject({ kind: 'zcode', title: 'zc', lastAction: 'Write sample.ts' });
    expect(JSON.stringify(events)).not.toContain('private ');
  });

  it('reads the camelCase permission event and sends feedback without changing lasting permissions', () => {
    const payload = { sessionId: 'zc-1', cwd: '/work/zc', hookEventName: 'PermissionRequest',
      toolName: 'Write', toolInput: { file_path: 'sample.ts', content: 'new content' } };
    const event = normalizeZCodeHook('permission-request', payload, 1)!;
    expect(event.notifyKind).toBe('permission_prompt');
    const approval = nativeApproval(event, payload);
    expect(approval).toMatchObject({ origin: 'zcode', detail: { tool: 'Write', context: JSON.stringify(payload.toolInput, null, 2) } });
    expect(nativePermissionOutput({ approvalId: 'approval', action: 'reply', text: 'Use an example file.', by: 'telegram' })).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'Use an example file.' } },
    });
  });

  it('uses only the native PermissionRequest ID outside the tool arguments', () => {
    const input = { command: 'printf example', tool_use_id: 'tool-supplied-id' };
    const request = { ...envelope, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: input };
    expect(zcodeToolIdentity(request)).toBeUndefined();
    expect(zcodeToolIdentity({ ...request, hook_event_name: 'PreToolUse', tool_use_id: 'native-id' })).toBeUndefined();
    expect(zcodeToolIdentity({ ...request, tool_use_id: 'native-id' })).toMatchObject({ id: 'native-id' });
  });
});

describe('Antigravity hooks', () => {
  const envelope = { conversationId: 'agy-1', workspacePaths: ['/work/agy'], cwd: '' };

  it('tracks the conversation without storing prompts or transcripts', () => {
    const events = [
      normalizeAntigravityHook('session-start', { ...envelope, hookEventName: 'SessionStart' }, 1),
      normalizeAntigravityHook('pre-invocation', { ...envelope, hookEventName: 'PreInvocation', invocationNum: 0, lastUserInput: 'private prompt' }, 2),
      normalizeAntigravityHook('pre-tool', { ...envelope, hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { CommandLine: 'printf hello' } } }, 3),
      normalizeAntigravityHook('pre-invocation', { ...envelope, hookEventName: 'PreInvocation', invocationNum: 1 }, 4),
      normalizeAntigravityHook('stop', { ...envelope, hookEventName: 'Stop', transcriptPath: '/private/transcript' }, 5),
    ] as AgentEvent[];
    const history = events.reduce<Session[]>((sessions, event) => [...sessions, reduceSession(sessions.at(-1), event)], []);
    expect(history.map(session => session.status)).toEqual(['idle', 'running', 'running', 'running', 'waiting_input']);
    expect(history.at(-1)).toMatchObject({ id: 'agy-1', kind: 'antigravity', title: 'agy', lastAction: 'run_command: printf hello' });
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('reports tool activity without replacing the native permission check', () => {
    expect(antigravityHookOutput('pre-tool')).toEqual({ decision: 'allow' });
    expect(antigravityHookOutput('stop')).toEqual({});
    expect(normalizeAntigravityHook('pre-tool', { ...envelope, hookEventName: 'PostToolUse' })).toBeUndefined();
    expect(normalizeAntigravityHook('pre-tool', { ...envelope, hookEventName: 'PreToolUse',
      toolCall: { name: 'read_file', args: { Path: 'src/index.ts' } },
    })?.tool?.input).toEqual({ file_path: 'src/index.ts' });
    expect(normalizeAntigravityHook('stop', { ...envelope, hookEventName: 'Stop', fullyIdle: false })).toBeUndefined();
  });
});
