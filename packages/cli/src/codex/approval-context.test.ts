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

  it('preserves the verified local execution environment while rejecting unknown environments', () => {
    const local = parseCommandApproval({ ...command, environmentId: 'local' });
    expect(local).toMatchObject({ environmentId: 'local', contextComplete: true });
    expect(commandDecision(local, 'accept', shown)).toEqual({ decision: 'accept' });
    for (const environmentId of ['remote', 'LOCAL', '', 1, {}]) {
      expect(commandDecision(parseCommandApproval({ ...command, environmentId }), 'accept', shown)).toBeUndefined();
    }
  });

  it('offers session approval only for a complete, safely displayed upstream request', () => {
    const view = parseCommandApproval(command);
    expect(commandDecision(view, 'acceptForSession', shown)).toEqual({ decision:'acceptForSession' });
    for (const change of [{ command:'bad\ncommand' }, { cwd:'relative' }, { reason:'hidden\u202e' }, { additionalPermissions:{ network:{enabled:true} } }]) {
      expect(parseCommandApproval({ ...command, ...change }).available).not.toContain('acceptForSession');
    }
  });

  it('retains a reusable command prefix only when the exact bounded rule is offered upstream', () => {
    const prefix = ['git', 'status'];
    const offered = (value: unknown) => ({ acceptWithExecpolicyAmendment: { execpolicy_amendment: value } });
    const view = (proposal: unknown, options: unknown[]) => parseCommandApproval({ ...command, proposedExecpolicyAmendment: proposal, availableDecisions: options });
    expect(view(prefix, ['accept', offered(prefix)]).execPolicyPrefix).toEqual(prefix);
    expect(view(prefix, ['accept', offered(['git'])]).execPolicyPrefix).toBeUndefined();
    expect(view(prefix, ['accept']).execPolicyPrefix).toBeUndefined();
    expect(view(prefix, [offered(prefix), offered(prefix)]).execPolicyPrefix).toBeUndefined();
    expect(view(['git', 'bad\nline'], [offered(['git', 'bad\nline'])]).execPolicyPrefix).toBeUndefined();
    expect(view([], [offered([])]).execPolicyPrefix).toBeUndefined();
    expect(view(prefix, [{ acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix, extra: true } }]).execPolicyPrefix).toBeUndefined();
    expect(parseCommandApproval({ ...command, environmentId: 'remote', proposedExecpolicyAmendment: prefix, availableDecisions: [offered(prefix)] }).execPolicyPrefix).toBeUndefined();
    for (const change of [{ command: 'git\nstatus' }, { cwd: 'relative' }, { reason: 'hidden\u202e' }, { networkApprovalContext: { host: 'example.test', protocol: 'https' } }]) {
      expect(parseCommandApproval({ ...command, ...change, proposedExecpolicyAmendment: prefix, availableDecisions: [offered(prefix)] }).execPolicyPrefix).toBeUndefined();
    }
    const review = view(prefix, ['accept', offered(prefix)]);
    const proof = { ...shown, persistentPrefix: true };
    const response = commandDecision(review, 'acceptPrefix', proof);
    expect(response).toEqual({ decision: offered(prefix) });
    expect(commandDecision(review, 'acceptPrefix', shown)).toBeUndefined();
    expect(commandDecision(review, 'acceptPrefix', { ...proof, complete: false })).toBeUndefined();
    expect(commandDecision(review, offered(['git']), proof)).toBeUndefined();
    if (response && typeof response.decision !== 'string') response.decision.acceptWithExecpolicyAmendment.execpolicy_amendment.push('changed');
    expect(review.execPolicyPrefix).toEqual(prefix);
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

  it('allows only version-verified file updates with complete, matched unified hunks', () => {
    const params = { threadId:'thread', turnId:'turn', itemId:'item' };
    const change = { path:'a.txt', kind:{ type:'update', move_path:null }, diff:'@@ -1,2 +1,2 @@\n-old\n+new\n context\n' };
    const event = { threadId:'thread', turnId:'turn', item:{ type:'fileChange', id:'item', status:'inProgress', changes:[change] } };
    expect(parseFileApproval(params, event).contextComplete).toBe(false);
    expect(parseFileApproval(params, event, true)).toMatchObject({ contextComplete:true, available:['accept','acceptForSession','decline'], changes:[{path:'a.txt',diff:change.diff}] });
    expect(parseFileApproval(params, { ...event, turnId:'other' }, true).contextComplete).toBe(false);
    expect(parseFileApproval({ ...params, grantRoot:'/workspace' }, event, true).contextComplete).toBe(false);
    expect(parseFileApproval(params, { ...event, item:{ ...event.item, changes:[{ ...change, diff:'@@ -1,2 +1,2 @@\n-old\n+new\n' }] } }, true).contextComplete).toBe(false);
    expect(parseFileApproval(params, { ...event, item:{ ...event.item, changes:[{ ...change, diff:change.diff.slice(0,-1) }] } }, true).contextComplete).toBe(false);
    expect(parseFileApproval(params, { ...event, item:{ ...event.item, changes:[{ ...change, kind:{type:'add'} }] } }, true).contextComplete).toBe(false);
    expect(parseFileApproval(params, { ...event, item:{ ...event.item, changes:[{ ...change, kind:{type:'update',move_path:'/other'} }] } }, true).contextComplete).toBe(false);
  });
  it('permits verified creation, deletion and moves only with complete content and single approval', () => {
    const params = { threadId:'thread', turnId:'turn', itemId:'item' };
    const event = (change: unknown) => ({ threadId:'thread', turnId:'turn', item:{ type:'fileChange', id:'item', status:'inProgress', changes:[change] } });
    const add = { path:'/tmp/new', kind:{ type:'add' }, diff:'first\nlast\n' };
    const del = { path:'/tmp/old', kind:{ type:'delete' }, diff:'first\nlast\n' };
    const move = { path:'/tmp/from', kind:{ type:'update', move_path:'/tmp/to' }, diff:'@@ -1 +1 @@\n-old\n+new\n\n\nMoved to: /tmp/to' };
    for (const change of [add, del, move]) {
      expect(parseFileApproval(params, event(change), true).contextComplete).toBe(false);
      expect(parseFileApproval(params, event(change), true, true)).toMatchObject({ contextComplete:true, available:['accept','decline'] });
    }
    expect(parseFileApproval(params, event(move), true, true).changes[0]).toMatchObject({ movePath:'/tmp/to', diff:'@@ -1 +1 @@\n-old\n+new\n' });
    expect(parseFileApproval(params, event({ ...move, diff:move.diff.replace('/tmp/to','/tmp/other') }), true, true).contextComplete).toBe(false);
    expect(parseFileApproval(params, event({ ...add, diff:'truncated' }), true, true).contextComplete).toBe(false);
    expect(parseFileApproval(params, event({ ...del, path:'/tmp/evil\npath' }), true, true).contextComplete).toBe(false);
    expect(parseFileApproval({ ...params, grantRoot:'/tmp' }, event(add), true, true).contextComplete).toBe(false);
  });

});
