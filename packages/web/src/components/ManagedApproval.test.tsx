import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ManagedApprovalCard, type ManagedApproval } from './ManagedApproval';

it('shows the execution environment on a command approval', () => {
  const approval: ManagedApproval = { id:'approval', threadId:'thread', status:'pending', view:{ kind:'command', cwd:'/workspace', command:'pwd', environmentId:'local', contextComplete:true, available:['accept'] } };
  const html = renderToStaticMarkup(<ManagedApprovalCard approval={approval} busy={false} onDecide={() => {}} />);
  expect(html).toContain('Environment:');
  expect(html).toContain('local');
  expect(html).toContain('Allow once');
});

it('identifies the offered command or host session scope and requires a review hash', () => {
  const approval: ManagedApproval = { id:'approval', threadId:'thread', status:'pending', contextHash:'a'.repeat(64), view:{ kind:'command', cwd:'/workspace', command:'curl https://example.test', contextComplete:true, available:['accept','acceptForSession'] } };
  const render = (value: ManagedApproval) => renderToStaticMarkup(<ManagedApprovalCard approval={value} busy={false} onDecide={() => {}} />);
  expect(render(approval)).toContain('Allow command for session');
  expect(render({ ...approval, contextHash:undefined })).not.toContain('Allow command for session');
  const network = render({ ...approval, view:{ ...approval.view, network:{protocol:'https', host:'example.test'} } });
  expect(network).toContain('Allow host for session');
  expect(network).toContain('allows this host for this conversation');
});

it('shows the exact persistent rule and only offers it with a complete reviewed context', () => {
  const approval: ManagedApproval = { id:'approval', threadId:'thread', status:'pending', contextHash:'a'.repeat(64), view:{ kind:'command', cwd:'/workspace', command:'git status', contextComplete:true, available:['accept','decline'], execPolicyPrefix:['git','status'] } };
  const render = (value: ManagedApproval) => renderToStaticMarkup(<ManagedApprovalCard approval={value} busy={false} onDecide={() => {}} />);
  const html = render(approval);
  expect(html).toContain('[&quot;git&quot;,&quot;status&quot;]');
  expect(html).toContain('across sessions');
  expect(html).toContain('Allow similar persistently');
  expect(html.indexOf('Allow once')).toBeLessThan(html.indexOf('Allow similar persistently'));
  expect(html.indexOf('Allow similar persistently')).toBeLessThan(html.indexOf('Deny'));
  expect(render({ ...approval, contextHash:undefined })).not.toContain('Allow similar persistently');
  expect(render({ ...approval, view:{ ...approval.view, contextComplete:false } })).not.toContain('Allow similar persistently');
});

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

it('displays requested permissions and requires an explicit selection', () => {
  const approval: ManagedApproval = { id:'approval', threadId:'thread', status:'pending', contextHash:'a'.repeat(64), view:{ kind:'permission', cwd:'/workspace', environmentId:'local', contextComplete:true, sessionAvailable:true, available:['grant','decline'], choices:[{id:'network',kind:'network'},{id:'read:1',kind:'read',path:'/workspace/a'},{id:'write:2',kind:'write',path:'/workspace/b'}] } };
  const html = renderToStaticMarkup(<ManagedApprovalCard approval={approval} busy={false} onDecide={() => {}} />);
  expect(html).toContain('Network access');
  expect(html).toContain('Read: /workspace/a');
  expect(html).toContain('Write: /workspace/b');
  expect(html).toContain('Environment:');
  expect(html).toContain('the rest of this session');
  expect(html).toMatch(/<button disabled=""[^>]*>Grant selected for this turn/);
  expect(html).toMatch(/<button disabled=""[^>]*>Grant selected for this session/);
  expect(html).toContain('Deny all');
});

it('shows both paths for a move approval', () => {
  const approval: ManagedApproval = { id:'approval', threadId:'thread', status:'pending', contextHash:'a'.repeat(64), view:{ kind:'file', contextComplete:true, available:['accept','decline'], changes:[{path:'/tmp/from',movePath:'/tmp/to',operation:'update',diff:'@@ -1 +1 @@\n-old\n+new\n'}] } };
  const html = renderToStaticMarkup(<ManagedApprovalCard approval={approval} busy={false} onDecide={() => {}} />);
  expect(html).toContain('move:');
  expect(html).toContain('/tmp/from');
  expect(html).toContain('/tmp/to');
  expect(html).not.toContain('Allow these files for this session');
});
