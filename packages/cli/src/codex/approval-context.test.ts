import { describe, expect, it } from 'vitest';
import { commandDecision, parseCommandApproval, parseFileApproval } from './approval-context.js';

const command = {
  threadId: 'thread', turnId: 'turn', itemId: 'item', kind: 'command',
  command: 'git status', cwd: '/workspace', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
};
const shown = { complete: true, sessionScope: true };

describe('Codex approval context', () => {
  it('only allows a decision offered by upstream with its full context displayed', () => {
    const view = parseCommandApproval(command);
    expect(commandDecision(view, 'accept', shown)).toEqual({ decision: 'accept' });
    expect(commandDecision(view, 'acceptForSession', { ...shown, sessionScope: false })).toBeUndefined();
    expect(commandDecision(view, 'accept', { ...shown, complete: false })).toBeUndefined();
    expect(commandDecision(view, { acceptWithExecpolicyAmendment: {} }, shown)).toBeUndefined();
    expect(commandDecision(parseCommandApproval({ ...command, availableDecisions: ['decline'] }), 'accept', shown)).toBeUndefined();
    expect(commandDecision(parseCommandApproval({ ...command, availableDecisions: null }), 'accept', shown)).toBeUndefined();
  });

  it('disables approval for missing or unrecognized context, while preserving explicit decline', () => {
    for (const change of [
      { command: null }, { cwd: null }, { kind: 'writeStdin' }, { extraPermission: 'unknown' },
      { additionalPermissions: { network: { enabled: true } } }, { environmentId: 'remote' }, { command: 'x'.repeat(140_000) },
    ]) {
      const view = parseCommandApproval({ ...command, ...change });
      expect(commandDecision(view, 'accept', shown)).toBeUndefined();
      expect(commandDecision(view, 'decline', shown)).toEqual({ decision: 'decline' });
    }
  });

  it('requires a complete recognized network target', () => {
    const view = parseCommandApproval({ ...command, networkApprovalContext: { host: 'example.test', protocol: 'https' } });
    expect(view.network).toEqual({ host: 'example.test', protocol: 'https' });
    expect(commandDecision(view, 'accept', shown)).toBeDefined();
    for (const networkApprovalContext of [{ host: '', protocol: 'https' }, { host: 'example.test' }, { host: 'example.test', protocol: 'other' }, { host: 'example.test', protocol: 'https', port: 3 }]) {
      expect(commandDecision(parseCommandApproval({ ...command, networkApprovalContext }), 'accept', shown)).toBeUndefined();
    }
  });

  it('matches file items by thread, turn and item, but leaves approval disabled until diff completeness is verified', () => {
    const params = { threadId: 'thread', turnId: 'turn', itemId: 'item' };
    const item = { type: 'fileChange', id: 'item', changes: [{ path: 'a.txt', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-old\n+new\n' }] };
    const event = { threadId: 'thread', turnId: 'turn', item };
    const view = parseFileApproval(params, event);
    expect(view.changes).toHaveLength(1);
    expect(view.contextComplete).toBe(false);
    expect(parseFileApproval(params, { ...event, turnId: 'different' }).changes).toEqual([]);
    expect(parseFileApproval(params, { ...event, item: { ...item, id: 'different' } }).changes).toEqual([]);
    expect(parseFileApproval(params, { ...event, item: { ...item, changes: [{ ...item.changes[0], diff: '' }] } }).changes).toEqual([]);
  });
});
