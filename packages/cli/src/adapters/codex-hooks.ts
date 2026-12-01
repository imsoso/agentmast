import { basename } from 'node:path';
import { MAX_APPROVAL_REPLY_LENGTH, type AgentEvent, type ApprovalRequest } from '@agentdeck/shared';
import { MAX_CODEX_APPROVAL_INPUT_BYTES } from '../approval-limits.js';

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

export function codexApproval(event: AgentEvent, payload: unknown) {
  const { tool_name: tool, tool_input: input } = payload as Record<string, unknown>;
  if (typeof tool !== 'string' || (tool !== 'Bash' && tool !== 'apply_patch' && !tool.startsWith('mcp__'))) return;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_CODEX_APPROVAL_INPUT_BYTES) return;

  const { command, description, ...context } = input as Record<string, unknown>;
  const detail: ApprovalRequest['detail'] = { tool };
  if (typeof description === 'string') detail.description = description;
  else if (description !== undefined) context.description = description;
  if (tool === 'Bash' || tool === 'apply_patch') {
    if (typeof command !== 'string' || !command.trim()) return;
    if (tool === 'Bash') detail.command = command;
    else detail.diffPreview = command;
  } else if (command !== undefined) {
    context.command = command;
  }
  if (Object.keys(context).length) detail.context = JSON.stringify(context, null, 2);
  return {
    sessionId: event.sessionId, turnId: event.turnId, cwd: event.cwd, title: event.title,
    origin: 'codex' as const, risk: 'unrated' as const, summary: 'Codex permission request', detail, tool: event.tool,
  };
}

export function codexPermissionOutput(value: unknown) {
  if (!value || typeof value !== 'object') return;
  const { approvalId, action, by, text } = value as Record<string, unknown>;
  if (typeof approvalId !== 'string' || !approvalId || (by !== 'web' && by !== 'telegram')) return;
  const reply = typeof text === 'string' && text.length <= MAX_APPROVAL_REPLY_LENGTH ? text.trim() : '';
  const decision = action === 'approve' ? { behavior: 'allow' }
    : action === 'reject' ? { behavior: 'deny', message: 'Rejected in AgentDeck.' }
    : action === 'reply' && reply ? { behavior: 'deny', message: reply }
    : undefined;
  if (decision) return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}
