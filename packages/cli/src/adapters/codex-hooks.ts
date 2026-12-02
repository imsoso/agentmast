import { basename } from 'node:path';
import type { AgentEvent } from '@agentdeck/shared';

export const CODEX_HOOKS = {
  SessionStart: { argument: 'session-start', type: 'session_start' },
  UserPromptSubmit: { argument: 'prompt', type: 'prompt' },
  PreToolUse: { argument: 'pre-tool', type: 'tool_pre' },
  PostToolUse: { argument: 'post-tool', type: 'tool_post' },
  PermissionRequest: { argument: 'permission-request', type: 'notify' },
  Stop: { argument: 'stop', type: 'stop' },
  Interrupt: { argument: 'interrupt', type: 'interrupt' },
  SessionEnd: { argument: 'session-end', type: 'session_end' },
} as const satisfies Record<string, { argument: string; type: AgentEvent['type'] }>;

function toolPreview(data: Record<string, unknown>): AgentEvent['tool'] {
  if (typeof data.tool_name !== 'string' || !data.tool_name) return;
  const input = data.tool_input && typeof data.tool_input === 'object'
    ? data.tool_input as Record<string, unknown> : {};
  const command = typeof input.command === 'string' ? input.command : undefined;
  if (data.tool_name === 'apply_patch') {
    // Codex puts the entire patch in command. Display the affected file without copying patch contents.
    const filePath = command?.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/m)?.[1];
    return { name: 'Edit', input: filePath ? { file_path: filePath.slice(0, 512) } : {} };
  }
  const preview = Object.fromEntries(
    ['command', 'file_path', 'path', 'pattern'].flatMap(key => typeof input[key] === 'string' ? [[key, input[key].slice(0, 512)]] : []),
  );
  return { name: data.tool_name, input: preview };
}

export function normalizeCodexHook(argument: string, payload: unknown, ts = Date.now()): AgentEvent | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const data = payload as Record<string, unknown>;
  const name = data.hook_event_name;
  const sessionId = data.session_id;
  if (typeof sessionId !== 'string' || !sessionId || typeof name !== 'string' || !Object.hasOwn(CODEX_HOOKS, name)) return;
  const handler = CODEX_HOOKS[name as keyof typeof CODEX_HOOKS];
  if (handler.argument !== argument) return;
  if (name === 'SessionStart' && data.source === 'compact') return;

  const cwd = typeof data.cwd === 'string' && data.cwd ? data.cwd : undefined;
  const event: AgentEvent = { sessionId, kind: 'codex', ts, type: handler.type, cwd };
  if (typeof data.turn_id === 'string' && data.turn_id) event.turnId = data.turn_id;
  if (cwd) event.title = basename(cwd) || cwd;
  switch (name) {
    case 'UserPromptSubmit':
      event.text = 'Awaiting Codex response';
      break;
    case 'PreToolUse':
    case 'PostToolUse':
      event.tool = toolPreview(data);
      break;
    case 'PermissionRequest':
      event.notifyKind = 'permission_prompt';
      event.tool = toolPreview(data);
      break;
    case 'Interrupt':
      event.text = 'Turn interrupted';
      break;
  }
  return event;
}
