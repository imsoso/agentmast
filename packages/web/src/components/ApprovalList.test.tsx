import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { ApprovalRequest } from '@agentdeck/shared';
import { ApprovalList } from './ApprovalList';

const request = (id: string, createdAt: number): ApprovalRequest => ({
  id, sessionId: 'session', createdAt, expiresAt: 1000, risk: 'unrated', summary: id, detail: { tool: 'Bash' }, origin: 'codex',
});

it('places the latest approval first and shows active numbers only for its shortcuts', () => {
  const html = renderToStaticMarkup(<ApprovalList approvals={[request('old', 1), request('new', 2)]} connected onDecide={() => {}} shortcutApprovalId="new" />);
  expect(html.indexOf('approval-new')).toBeLessThan(html.indexOf('more approval'));
  expect(html).toContain('aria-keyshortcuts="1"');
  expect(html).toContain('aria-keyshortcuts="4"');
  expect(html).toMatch(/<kbd[^>]*>1<\/kbd>/);
  const inactive = renderToStaticMarkup(<ApprovalList approvals={[request('old', 1)]} connected onDecide={() => {}} shortcutApprovalId="new" />);
  expect(inactive).not.toContain('aria-keyshortcuts');
  expect(inactive).toContain('approval-key-inactive');
});

it('renders a managed command with the same compact visual hierarchy and complete context', () => {
  const approval = { id: 'managed', threadId: 'thread', status: 'pending' as const, view: { kind: 'command' as const, command: 'printf test', cwd: '/workspace', environmentId: 'local', contextComplete: true, available: ['accept', 'decline'] } };
  const html = renderToStaticMarkup(<ApprovalList approvals={[]} connected onDecide={() => {}} managedApprovals={[approval]} onManagedDecide={() => {}} />);
  expect(html).toContain('text-sm font-medium text-amber-100');
  expect(html).toContain('font-mono text-xs leading-5');
  expect(html).toContain('/workspace');
  expect(html).toContain('printf test');
  expect(html).toContain('Allow once');
});

it('shows each native update with its precise destination and complete rule', () => {
  const approval = { ...request('native', 1), origin:'claude-code' as const, permissionSuggestions:[{id:'hash',display:JSON.stringify({type:'addRules',rules:[{toolName:'Bash',ruleContent:'npm test:*'}],behavior:'allow',destination:'session'})}] };
  const html = renderToStaticMarkup(<ApprovalList approvals={[approval]} connected onDecide={() => {}} />);
  expect(html).toContain('Add permission rules · current session only');
  expect(html).toContain('npm test:*');
  expect(html).toContain('Approve update 1');
});
