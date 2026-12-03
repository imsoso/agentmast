import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ManagedQuestions, type ManagedInput } from './ManagedQuestions';

it('masks secret answers and shows the complete question and option descriptions', () => {
  const request: ManagedInput = { id:'request', threadId:'thread', status:'pending', questions:[
    { id:'secret', header:'Sensitive', question:'Enter secret', isSecret:true, isOther:false, options:[{label:'first',description:'First description'}] },
    { id:'choice', header:'Choice', question:'Choose', isSecret:false, isOther:true, options:[{label:'A',description:'Option A'}] },
  ] };
  const html = renderToStaticMarkup(<ManagedQuestions request={request} busy={false} onAnswer={async () => {}} />);
  expect(html).toContain('type="password"');
  expect(html).toContain('First description');
  expect(html).toContain('Option A');
  expect(html).toContain('Other answer');
  expect(html).not.toContain('synthetic-secret');
});
