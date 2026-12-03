import { describe, expect, it } from 'vitest';
import { CLAUDE_HOOKS, normalizeClaudeHook } from './claude-hooks.js';

const payloads = {
  SessionStart: { source: 'startup' },
  UserPromptSubmit: { prompt: 'Add a test' },
  PreToolUse: { tool_name: 'Write', tool_input: { file_path: '/project/api.test.ts', content: 'file contents' } },
  PermissionRequest: { tool_name: 'Bash', tool_input: { command: 'npm test' } },
  PostToolUse: { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: 'test output' } },
  PostToolUseFailure: { tool_name: 'Bash', tool_input: { command: 'npm test' }, error: 'private error' },
  Notification: { notification_type: 'permission_prompt', message: 'Claude needs your permission' },
  Stop: { stop_hook_active: false },
  SessionEnd: { reason: 'exit' },
};

describe('Claude Code hook payloads', () => {
  it('maps the documented events to dashboard events', () => {
    const events = Object.entries(CLAUDE_HOOKS).map(([name, { argument }]) => normalizeClaudeHook(argument, {
      hook_event_name: name,
      session_id: 'sample-session',
      cwd: '/workspace/project',
      transcript_path: '/private/transcript.jsonl',
      ...payloads[name as keyof typeof payloads],
    }, 42));

    expect(JSON.parse(JSON.stringify(events))).toMatchSnapshot();
  });

  it('ignores missing session IDs and mismatched events', () => {
    expect(normalizeClaudeHook('stop', { hook_event_name: 'Stop' })).toBeUndefined();
    expect(normalizeClaudeHook('stop', { hook_event_name: 'PostToolUse', session_id: 'another-event' })).toBeUndefined();
    expect(normalizeClaudeHook('stop', null)).toBeUndefined();
  });

  it.each(['idle_prompt', 'auth_success', undefined])('classifies notification %s', notification_type => {
    expect(normalizeClaudeHook('notify', {
      hook_event_name: 'Notification',
      session_id: 'session',
      notification_type,
    })?.notifyKind).toBe(notification_type === 'idle_prompt' ? 'idle_prompt' : 'other');
  });
});
