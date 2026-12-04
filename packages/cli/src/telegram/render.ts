import { describePermissionSuggestion, type ApprovalRequest, type Decision } from '@agentdeck/shared';

export const MESSAGE_BUDGET = 3700;

export interface TelegramApproval {
  request: ApprovalRequest;
  fullText: string;
  actionable: boolean;
  decision?: Decision;
}

export function approvalText(approval: ApprovalRequest): string | undefined {
  const { detail } = approval;
  const suggestions = approval.permissionSuggestions?.map((suggestion, index) => `Suggested permission update ${index + 1}: ${describePermissionSuggestion(suggestion.display)}\n${suggestion.display}`).join('\n\n');
  const addSuggestions = (text: string) => suggestions ? `${text}\n\n${suggestions}` : text;
  if (approval.origin === 'zcode') {
    // Only a read with a bounded, explicit path can be reviewed from Telegram.
    if (detail.tool !== 'Read' || typeof detail.filePath !== 'string' || !detail.filePath.trim()
      || detail.filePath.length > 512 || /[\p{Cc}\p{Cf}]/u.test(detail.filePath)) return;
    try {
      const context: unknown = detail.context ? JSON.parse(detail.context) : {};
      if (!context || typeof context !== 'object' || Array.isArray(context)
        || Object.keys(context).some(key => key !== 'file_path')) return;
    } catch { return; }
    return addSuggestions(`NATIVE · ZCode permission request\nRead\n${detail.filePath}`);
  }
  if (approval.origin === 'claude-code') {
    // Avoid transmitting file contents or unreviewed tool arguments in chat.
    if (detail.tool !== 'Bash' || !detail.command || detail.context || detail.diffPreview
      || detail.command.length > 1000 || /[\p{Cc}\p{Cf}]/u.test(detail.command)) return;
    return addSuggestions(`NATIVE · Claude Code permission request\nBash\n${detail.command}`);
  }
  return [
    `${approval.origin ? 'NATIVE' : approval.risk.toUpperCase()} · ${approval.summary}`,
    detail.tool, detail.description, detail.command, detail.filePath, detail.diffPreview, detail.context,
  ].filter(Boolean).join('\n');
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
