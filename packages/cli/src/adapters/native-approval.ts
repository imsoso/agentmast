import { MAX_APPROVAL_REPLY_LENGTH, type AgentEvent, type ApprovalRequest } from '@agentdeck/shared';
import { MAX_NATIVE_APPROVAL_INPUT_BYTES } from '../approval-limits.js';
import { permissionSuggestions } from './permission-suggestions.js';

export function nativeApproval(event: AgentEvent, payload: unknown) {
  const origin = event.kind;
  if ((origin !== 'codex' && origin !== 'zcode' && origin !== 'claude-code') || !payload || typeof payload !== 'object') return;
  const data = payload as Record<string, unknown>;
  const tool = data.tool_name ?? data.toolName;
  const input = data.tool_input ?? data.toolInput;
  if (typeof tool !== 'string' || !tool) return;
  // These interactive tools require a structured updatedInput, not a generic allow.
  if (origin === 'claude-code' && (tool === 'AskUserQuestion' || tool === 'ExitPlanMode')) return;
  if (origin === 'codex' && tool !== 'Bash' && tool !== 'apply_patch' && !tool.startsWith('mcp__')) return;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return;
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_NATIVE_APPROVAL_INPUT_BYTES) return;

  const { command, description, ...context } = input as Record<string, unknown>;
  const detail: ApprovalRequest['detail'] = { tool };
  if ((origin === 'zcode' || origin === 'claude-code') && (tool === 'Read' || tool === 'Write' || tool === 'Edit') && typeof context.file_path === 'string') {
    detail.filePath = context.file_path;
  }
  if (typeof description === 'string') detail.description = description;
  else if (description !== undefined) context.description = description;
  const patch = tool === 'apply_patch' || tool === 'ApplyPatch';
  if ((tool === 'Bash' || (origin === 'codex' && patch)) && (typeof command !== 'string' || !command.trim())) return;
  if ((tool === 'Bash' || patch) && typeof command === 'string') {
    if (tool === 'Bash') detail.command = command;
    else detail.diffPreview = command;
  } else if (command !== undefined) {
    context.command = command;
  }
  if (Object.keys(context).length) detail.context = JSON.stringify(context, null, 2);
  const suggestions = origin === 'claude-code' || origin === 'zcode' ? permissionSuggestions(data.permission_suggestions ?? data.permissionSuggestions) : [];
  return {
    sessionId: event.sessionId, turnId: event.turnId, cwd: event.cwd, title: event.title,
    origin, risk: 'unrated' as const, summary: origin === 'zcode' ? 'ZCode permission request' : origin === 'claude-code' ? 'Claude Code permission request' : 'Codex permission request',
    detail, tool: event.tool, ...(suggestions.length ? { permissionSuggestions: suggestions } : {}),
  };
}

export function nativePermissionOutput(value: unknown, payload?: unknown) {
  if (!value || typeof value !== 'object') return;
  const { approvalId, action, by, text, suggestionId } = value as Record<string, unknown>;
  if (typeof approvalId !== 'string' || !approvalId || (by !== 'web' && by !== 'telegram')) return;
  const reply = typeof text === 'string' && text.length <= MAX_APPROVAL_REPLY_LENGTH ? text.trim() : '';
  const original = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const matched = typeof suggestionId === 'string' ? permissionSuggestions(original.permission_suggestions ?? original.permissionSuggestions).find(suggestion => suggestion.id === suggestionId) : undefined;
  if (suggestionId !== undefined && (action !== 'approve' || !matched)) return;
  const decision = action === 'approve' ? { behavior: 'allow', ...(matched ? { updatedPermissions: [JSON.parse(matched.display)] } : {}) }
    : action === 'reject' ? { behavior: 'deny', message: 'Rejected in AgentMast.' }
    : action === 'reply' && reply ? { behavior: 'deny', message: reply }
    : undefined;
  if (decision) return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}
