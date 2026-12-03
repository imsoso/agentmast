import type { ApprovalRequest, Decision } from '@agentdeck/shared';

export const MESSAGE_BUDGET = 3700;

export interface TelegramApproval {
  request: ApprovalRequest;
  fullText: string;
  actionable: boolean;
  decision?: Decision;
}

export function approvalText(approval: ApprovalRequest): string | undefined {
  const { detail } = approval;
  if (approval.origin === 'zcode') {
    // Only a read with a bounded, explicit path can be reviewed from Telegram.
    if (detail.tool !== 'Read' || typeof detail.filePath !== 'string' || !detail.filePath.trim()
      || detail.filePath.length > 512 || /[\p{Cc}\p{Cf}]/u.test(detail.filePath)) return;
    return `NATIVE · ZCode permission request\nRead\n${detail.filePath}`;
  }
  return [
    `${approval.origin ? 'NATIVE' : approval.risk.toUpperCase()} · ${approval.summary}`,
    detail.tool, detail.description, detail.command, detail.filePath, detail.diffPreview, detail.context,
  ].filter(Boolean).join('\n');
}

function resultText(item: TelegramApproval): string {
  const d = item.decision;
  if (!d) return 'Awaiting decision';
  const destination = item.request.origin === 'zcode' ? 'ZCode' : item.request.origin === 'codex' ? 'Codex' : 'the terminal';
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
        .map(({ request }) => [
          { text: 'Approve', callback_data: `a:${request.id}:approve` },
          { text: 'Reject', callback_data: `a:${request.id}:reject` },
          { text: 'Reply', callback_data: `a:${request.id}:reply` },
          ...(request.origin ? [{ text: `Use ${request.origin === 'zcode' ? 'ZCode' : 'Codex'}`, callback_data: `a:${request.id}:defer` }] : []),
        ]),
    },
    link_preview_options: { is_disabled: true } as const,
  };
}
