import { createHash } from 'node:crypto';
import { describePermissionSuggestion, type ApprovalRequest, type Decision } from '@agentdeck/shared';

export const MESSAGE_BUDGET = 3700;
const MAX_APPROVAL_TEXT = 3200;

export interface TelegramApproval {
  request: ApprovalRequest;
  fullText: string;
  presentationHash?: string;
  actionable: boolean;
  decision?: Decision;
}

const isSafeLine = (value: unknown, max = 512): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);

const isSafeMultiline = (value: unknown): value is string =>
  typeof value === 'string' && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}]/u.test(value);

function parseContext(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* fall through */ }
}

export function approvalPresentationHash(request: ApprovalRequest, fullText: string): string {
  return createHash('sha256').update(JSON.stringify({ request, fullText })).digest('hex');
}

export function approvalText(approval: ApprovalRequest): string | undefined {
  const { detail } = approval;
  const suggestions = approval.permissionSuggestions?.map((suggestion, index) => `Suggested permission update ${index + 1}: ${describePermissionSuggestion(suggestion.display)}\n${suggestion.display}`).join('\n\n');
  const addSuggestions = (text: string) => {
    const combined = suggestions ? `${text}\n\n${suggestions}` : text;
    return combined.length <= MAX_APPROVAL_TEXT ? combined : undefined;
  };
  if (approval.origin === 'zcode' || approval.origin === 'claude-code') {
    const label = approval.origin === 'zcode' ? 'ZCode' : 'Claude Code';
    if (detail.diffPreview !== undefined) return;
    if (detail.description !== undefined && (!isSafeMultiline(detail.description) || detail.description.length > 512)) return;
    const context = parseContext(detail.context);
    if (!context) return;

    if (detail.tool === 'Read') {
      const filePath = detail.filePath ?? context.file_path;
      if (detail.command !== undefined || !isSafeLine(filePath) || !filePath.trim()) return;
      if (detail.filePath && context.file_path !== undefined && context.file_path !== detail.filePath) return;
      if (Object.keys(context).some(key => !['file_path', 'offset', 'limit'].includes(key))) return;
      for (const key of ['offset', 'limit'] as const) {
        if (context[key] !== undefined && (typeof context[key] !== 'number' || !Number.isSafeInteger(context[key]) || (context[key] as number) < 0)) return;
      }
      const range = [context.offset !== undefined ? `Offset: ${context.offset}` : '', context.limit !== undefined ? `Limit: ${context.limit}` : ''].filter(Boolean).join('\n');
      return addSuggestions([`NATIVE · ${label} permission request`, 'Read', filePath, range, detail.description].filter(Boolean).join('\n'));
    }

    if (detail.tool === 'Bash') {
      if (detail.filePath !== undefined || typeof detail.command !== 'string' || !detail.command.trim()
        || detail.command.length > 2000 || !isSafeMultiline(detail.command)) return;
      const entries = Object.entries(context);
      if (entries.length > 8) return;
      const extra: string[] = [];
      for (const [key, value] of entries) {
        if (!isSafeLine(key, 64)) return;
        if (typeof value === 'string') {
          if (value.length > 256 || !isSafeMultiline(value)) return;
          extra.push(`${key}: ${value}`);
        } else if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') {
          extra.push(`${key}: ${String(value)}`);
        } else return;
      }
      return addSuggestions([
        `NATIVE · ${label} permission request`,
        'Bash',
        detail.command,
        detail.description,
        extra.length ? `Arguments:\n${extra.join('\n')}` : '',
      ].filter(Boolean).join('\n'));
    }

    if (detail.tool === 'Write') {
      const filePath = detail.filePath ?? context.file_path;
      if (detail.command !== undefined || !isSafeLine(filePath) || !filePath.trim()) return;
      if (detail.filePath && context.file_path !== undefined && context.file_path !== detail.filePath) return;
      if (Object.keys(context).some(key => !['file_path', 'content'].includes(key)) || !isSafeMultiline(context.content)) return;
      return addSuggestions([
        `NATIVE · ${label} permission request`,
        'Write',
        `File: ${filePath}`,
        detail.description,
        `Content:\n${context.content}`,
      ].filter(Boolean).join('\n'));
    }

    if (detail.tool === 'Edit') {
      const filePath = detail.filePath ?? context.file_path;
      if (detail.command !== undefined || !isSafeLine(filePath) || !filePath.trim()) return;
      if (detail.filePath && context.file_path !== undefined && context.file_path !== detail.filePath) return;
      if (Object.keys(context).some(key => !['file_path', 'old_string', 'new_string', 'replace_all'].includes(key))
        || !isSafeMultiline(context.old_string) || !isSafeMultiline(context.new_string)
        || (context.replace_all !== undefined && typeof context.replace_all !== 'boolean')) return;
      return addSuggestions([
        `NATIVE · ${label} permission request`,
        'Edit',
        `File: ${filePath}`,
        detail.description,
        context.replace_all !== undefined ? `Replace all: ${context.replace_all}` : '',
        `Remove:\n${context.old_string}`,
        `Add:\n${context.new_string}`,
      ].filter(Boolean).join('\n'));
    }

    return;
  }
  const body = [
    `${approval.origin ? 'NATIVE' : approval.risk.toUpperCase()} · ${approval.summary}`,
    detail.tool, detail.description, detail.command, detail.filePath, detail.diffPreview, detail.context,
  ].filter(Boolean).join('\n');
  return body.length <= MAX_APPROVAL_TEXT ? body : undefined;
}

function resultText(item: TelegramApproval): string {
  const d = item.decision;
  if (!d) return 'Awaiting decision';
  const destination = item.request.origin === 'zcode' ? 'ZCode' : item.request.origin === 'codex' ? 'Codex' : item.request.origin === 'claude-code' ? 'Claude Code' : item.request.origin === 'antigravity' ? 'Antigravity' : 'the terminal';
  if (d.by === 'timeout') return `Timed out · Continue in ${destination}`;
  if (d.by === 'session_end') return 'Session ended';
  if (d.by === 'cancelled') return 'Approval cancelled';
  if (d.action === 'defer') return `Continue in ${destination}`;
  const via = d.by === 'telegram' ? ' · via Telegram' : d.by === 'web' ? ' · via Web' : '';
  return { approve: 'Approved', reject: 'Rejected', reply: 'Reply sent' }[d.action] + via;
}

export function renderApprovals(header: string, items: TelegramApproval[]) {
  const text = items.map(item => {
    const body = item.actionable ? item.fullText : 'Open AgentMast to review the complete permission request.';
    return `${body}\n${resultText(item)}`;
  });
  return {
    text: [header, ...text].join('\n\n'),
    reply_markup: {
      inline_keyboard: items.filter(item => item.actionable && !item.decision)
        .flatMap(({ request }) => [[
          { text: 'Approve', callback_data: `a:${request.id}:approve` },
          ...(request.permissionSuggestions?.length ? [{ text:'Approve update 1', callback_data:`a:${request.id}:s0` }] : []),
          { text: 'Reject', callback_data: `a:${request.id}:reject` },
          ...(request.origin === 'antigravity' ? [] : [{ text: 'Reply', callback_data: `a:${request.id}:reply` }]),
          ...(request.origin ? [{ text: `Use ${request.origin === 'zcode' ? 'ZCode' : request.origin === 'claude-code' ? 'Claude Code' : request.origin === 'antigravity' ? 'Antigravity' : 'Codex'}`, callback_data: `a:${request.id}:defer` }] : []),
        ], ...(request.permissionSuggestions ?? []).slice(1).map((_suggestion, index) => [{ text:`Approve update ${index + 2}`, callback_data:`a:${request.id}:s${index + 1}` }])]),
    },
    link_preview_options: { is_disabled: true } as const,
  };
}
