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
