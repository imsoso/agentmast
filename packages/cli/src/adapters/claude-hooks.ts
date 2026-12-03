import { basename } from 'node:path';
import type { AgentEvent } from '@agentdeck/shared';

export const CLAUDE_HOOKS = {
  SessionStart: { argument: 'session-start', type: 'session_start' },
  UserPromptSubmit: { argument: 'prompt', type: 'prompt' },
  PreToolUse: { argument: 'pre-tool', type: 'tool_pre' },
  PermissionRequest: { argument: 'permission-request', type: 'notify' },
  PostToolUse: { argument: 'post-tool', type: 'tool_post' },
  PostToolUseFailure: { argument: 'post-tool-failure', type: 'tool_post' },
  Notification: { argument: 'notify', type: 'notify' },
  Stop: { argument: 'stop', type: 'stop' },
  SessionEnd: { argument: 'session-end', type: 'session_end' },
} as const satisfies Record<string, { argument: string; type: AgentEvent['type'] }>;

export const HOOK_MARKER = '--agentdeck-hook';

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.length ? value : undefined;
}

export function normalizeClaudeHook(argument: string, payload: unknown, ts = Date.now()): AgentEvent | undefined {
  const data = object(payload);
  const name = data?.hook_event_name;
  if (!data || typeof name !== 'string' || !Object.hasOwn(CLAUDE_HOOKS, name)) return;
  const handler = CLAUDE_HOOKS[name as keyof typeof CLAUDE_HOOKS];
  const sessionId = string(data.session_id);
  if (!sessionId || handler.argument !== argument) return;

  const cwd = string(data.cwd);
  const event: AgentEvent = { sessionId, kind: 'claude-code', ts, type: handler.type, cwd };
  switch (event.type) {
    case 'session_start':
      event.title = cwd ? basename(cwd) || cwd : undefined;
      break;
    case 'prompt':
      event.text = string(data.prompt)?.slice(0, 256);
      break;
    case 'tool_pre':
    case 'tool_post': {
      const name = string(data.tool_name);
      if (!name) break;
      const input = object(data.tool_input);
      event.tool = { name, input: {} };
      if (name === 'AskUserQuestion') event.inputCallId = string(data.tool_use_id) ?? 'question';
      if (input) {
        // Only send the fields needed to display the current action.
        event.tool.input = Object.fromEntries(
          ['command', 'file_path', 'path', 'pattern'].flatMap(key => typeof input[key] === 'string' ? [[key, input[key].slice(0, 2048)]] : []),
        );
      }
      break;
    }
    case 'notify':
      event.text = string(data.message)?.slice(0, 256);
      event.notifyKind = name === 'PermissionRequest' ? 'permission_prompt' : data.notification_type === 'permission_prompt' || data.notification_type === 'idle_prompt'
        ? data.notification_type : 'other';
      break;
  }
  return event;
}
