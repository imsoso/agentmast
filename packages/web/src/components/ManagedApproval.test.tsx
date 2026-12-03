import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ManagedApprovalCard, type ManagedApproval } from './ManagedApproval';

it('shows the complete diff and only offers approval with an exact review hash', () => {
  const approval: ManagedApproval = { id:'approval', threadId:'thread', status:'pending', contextHash:'a'.repeat(64), view:{ kind:'file', contextComplete:true, available:['accept','acceptForSession','decline'], changes:[{path:'/tmp/file',operation:'update',diff:'@@ -1 +1 @@\n-old\n+new\n'}] } };
  const render = (value: ManagedApproval) => renderToStaticMarkup(<ManagedApprovalCard approval={value} busy={false} onDecide={() => {}} />);
  const html = render(approval);
  expect(html).toContain('/tmp/file');
  expect(html).toContain('-old');
  expect(html).toContain('+new');
  expect(html).toContain('Allow once');
  expect(html).toContain('Allow these files for this session');
  expect(render({ ...approval, contextHash:undefined })).not.toContain('Allow once');
  expect(render({ ...approval, contextHash:undefined })).not.toContain('Allow these files for this session');
  expect(render({ ...approval, view:{ ...approval.view, contextComplete:false } })).not.toContain('Allow once');
});
