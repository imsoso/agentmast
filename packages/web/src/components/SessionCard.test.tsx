import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Session } from '@agentdeck/shared';
import { expect, it } from 'vitest';
import { SessionCard } from './SessionCard';

const session: Session = {
  id: 'test', kind: 'codex', status: 'running', title: 'Project', cwd: '/tmp/project',
  startedAt: 1, lastEventAt: 1, pendingInputCount: 1, pendingApprovalIds: [], tokens: {},
};
const card = (value: Session) => renderToStaticMarkup(<SessionCard session={value} approvals={[]} inputRequests={[]} connected now={2} onDecide={() => {}} onAnswerInput={() => {}} />);

it('explains where to answer unsupported questions without showing a misleading form', () => {
  const html = card(session);
  expect(html).toContain('Open this conversation in Codex to answer the question.');
  expect(html).toContain('If the question is no longer visible');
  expect(html).not.toContain('Send answer');
  expect(card({ ...session, pendingInputCount: undefined })).not.toContain('Open this conversation');
  expect(card({ ...session, kind: 'zcode' })).toContain('Open this conversation in ZCode');
});


it('does not show a native fallback hint while a web answer form is available', () => {
  const html = renderToStaticMarkup(<SessionCard session={{ ...session, kind: 'claude-code' }} approvals={[]} connected now={2} onDecide={() => {}} onAnswerInput={() => {}}
    inputRequests={[{ id: 'request', sessionId: 'test', origin: 'claude-code', expiresAt: 100, questions: [{ question: 'Example?', header: 'Example', options: [], multiSelect: false }] }]} />);
  expect(html).toContain('Send answer');
  expect(html).not.toContain('Open this conversation in Claude Code');
});

it('keeps Codex authorization next to the session approval and explains an unavailable request', () => {
  const html = renderToStaticMarkup(<SessionCard session={{ ...session, status: 'waiting_terminal', pendingInputCount: 0 }} approvals={[]} inputRequests={[]} connected now={2} onDecide={() => {}} onAnswerInput={() => {}} onCodexApprove={() => {}} codexApproveUnavailable />);
  expect(html).toContain('Approve in AgentMast');
  expect(html).toContain('暂不支持在网页审批此会话');
  const unrelated = renderToStaticMarkup(<SessionCard session={{ ...session, kind: 'zcode', status: 'waiting_terminal', pendingInputCount: 0 }} approvals={[]} inputRequests={[]} connected now={2} onDecide={() => {}} onAnswerInput={() => {}} onCodexApprove={() => {}} codexApproveUnavailable />);
  expect(unrelated).not.toContain('Approve in AgentMast');
});

it('provides a managed content target without directing an authenticated user to a different client', () => {
  const managed = card({ ...session, managed: true, managedThreadId: 'thread', status: 'waiting_input' });
  expect(managed).toContain('managed-content-test');
  expect(managed).not.toContain('Open this conversation in Codex');
});
