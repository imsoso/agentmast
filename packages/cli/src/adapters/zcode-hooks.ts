import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { AgentEvent } from '@agentdeck/shared';

export const ZCODE_HOOKS = {
  SessionStart: { argument: 'session-start', type: 'session_start' },
  UserPromptSubmit: { argument: 'prompt', type: 'prompt' },
  PreToolUse: { argument: 'pre-tool', type: 'tool_pre' },
  PermissionRequest: { argument: 'permission-request', type: 'notify' },
  PostToolUse: { argument: 'post-tool', type: 'tool_post' },
  PostToolUseFailure: { argument: 'post-tool-failure', type: 'tool_post' },
  Stop: { argument: 'stop', type: 'stop' },
} as const satisfies Record<string, { argument: string; type: AgentEvent['type'] }>;

export function zcodeToolIdentity(payload: unknown) {
  if (!payload || typeof payload !== 'object') return;
  const data = payload as Record<string, unknown>;
  if ((data.hook_event_name ?? data.hookEventName) !== 'PermissionRequest') return;
  const tool = data.tool_name ?? data.toolName;
  const input = data.tool_input ?? data.toolInput;
  if (typeof tool !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) return;
  const id = data.tool_use_id ?? data.toolUseId ?? data.tool_call_id ?? data.toolCallId;
  if (typeof id !== 'string' || !id.trim() || id.length > 512) return;
  return {
    id,
    fingerprint: createHash('sha256').update(JSON.stringify([tool, input])).digest('hex'),
  };
}

export function normalizeZCodeHook(argument: string, payload: unknown, ts = Date.now()): AgentEvent | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const data = payload as Record<string, unknown>;
  const eventName = data.hook_event_name ?? data.hookEventName;
  const sessionId = data.session_id ?? data.sessionId;
  if (typeof eventName !== 'string' || !Object.hasOwn(ZCODE_HOOKS, eventName) || typeof sessionId !== 'string' || !sessionId) return;
  const handler = ZCODE_HOOKS[eventName as keyof typeof ZCODE_HOOKS];
  if (handler.argument !== argument) return;

  const cwd = typeof data.cwd === 'string' && data.cwd ? data.cwd : undefined;
  const event: AgentEvent = { sessionId, kind: 'zcode', type: handler.type, ts, cwd };
  if (cwd) event.title = basename(cwd) || cwd;
  if (event.type === 'prompt') event.text = 'Awaiting ZCode response';
  if (event.type === 'notify') event.notifyKind = 'permission_prompt';

  const name = data.tool_name ?? data.toolName;
  const input = data.tool_input ?? data.toolInput;
  if ((event.type === 'tool_pre' || event.type === 'tool_post') && name === 'AskUserQuestion') {
    const id = data.tool_use_id ?? data.toolUseId ?? data.tool_call_id ?? data.toolCallId;
    event.inputCallId = typeof id === 'string' && id ? id : 'question';
  }
  if (typeof name === 'string' && name) {
    const args = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    event.tool = { name, input: Object.fromEntries(
      ['command', 'file_path', 'path', 'pattern'].flatMap(key => typeof args[key] === 'string' ? [[key, args[key].slice(0, 512)]] : []),
    ) };
  }
  return event;
}
