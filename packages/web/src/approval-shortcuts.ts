import type { ApprovalRequest, Session } from '@agentdeck/shared';

/** Pick one visible, unexpired request. Equal timestamps use arrival order. */
export function latestApproval(approvals: readonly ApprovalRequest[], sessions: Record<string, Session>, now: number): ApprovalRequest | undefined {
  let latest: ApprovalRequest | undefined;
  for (const approval of approvals) {
    const session = sessions[approval.sessionId];
    if (!session || session.status !== 'waiting_approval' || !session.pendingApprovalIds.includes(approval.id) || approval.expiresAt <= now) continue;
    if (!latest || approval.createdAt >= latest.createdAt) latest = approval;
  }
  return latest;
}

export type ApprovalShortcut = 'approve' | 'reject' | 'reply' | 'defer';

export function approvalShortcut(
  event: { key: string; defaultPrevented: boolean; repeat: boolean; isComposing: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  editable: boolean,
  hasNative: boolean,
): ApprovalShortcut | undefined {
  if (editable || event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key === '1') return 'approve';
  if (event.key === '2') return 'reject';
  if (event.key === '3') return 'reply';
  if (event.key === '4' && hasNative) return 'defer';
}
