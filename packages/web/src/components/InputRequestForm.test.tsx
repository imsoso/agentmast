import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { InputRequestForm } from './InputRequestForm';

it('renders question choices, free text and native fallback', () => {
  const html = renderToStaticMarkup(<InputRequestForm connected onAnswer={() => {}} request={{
    id: 'request', sessionId: 'session', origin: 'claude-code', expiresAt: 100,
    questions: [{ question: 'Example?', header: 'Example', options: [{ label: 'First', description: 'Details' }], multiSelect: false }],
  }} />);
  expect(html).toContain('Example?');
  expect(html).toContain('First');
  expect(html).toContain('Other answer');
  expect(html).toContain('Use Claude Code');
  expect(html).toContain('Send answer');
});
