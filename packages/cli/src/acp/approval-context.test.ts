import { expect, it } from 'vitest';
import { parseAcpApproval } from './approval-context.js';

const request = { sessionId:'session', toolCall:{toolCallId:'call',title:'Run command',kind:'execute',rawInput:{command:'pwd'}}, options:[{optionId:'yes',name:'Allow once',kind:'allow_once'},{optionId:'no',name:'Reject once',kind:'reject_once'},{optionId:'always',name:'Remember',kind:'allow_always'}] };

it('only returns the exact upstream single-use option IDs with the complete operation', () => {
  expect(parseAcpApproval(request, '/workspace')).toMatchObject({sessionId:'session',cwd:'/workspace',toolCallId:'call',allowOnce:{id:'yes'},rejectOnce:{id:'no'}});
  expect(parseAcpApproval(request, '/workspace')?.detail).toContain('pwd');
  for (const options of [request.options.slice(0,1), [...request.options,request.options[0]], [...request.options,{optionId:'other',name:'Allow',kind:'allow_once'}]]) {
    expect(parseAcpApproval({...request,options}, '/workspace')).toBeUndefined();
  }
});

it('accepts the observed agy tool call only when args and rawInput agree', () => {
  const call = {...request.toolCall,sessionUpdate:'tool_call',name:'run_command',args:request.toolCall.rawInput};
  expect(parseAcpApproval({...request,toolCall:call},'/workspace')).toBeDefined();
  expect(parseAcpApproval({...request,toolCall:{...call,args:{command:'other'}}},'/workspace')).toBeUndefined();
});

it('leaves missing, unknown or unreviewable operations with the native client', () => {
  for (const toolCall of [{toolCallId:'call'}, {...request.toolCall,rawInput:null}, {...request.toolCall,extra:'unknown'}, {...request.toolCall,title:'bad\nlabel'}, {...request.toolCall,rawInput:{command:'x'.repeat(20_000)}}]) {
    expect(parseAcpApproval({...request,toolCall}, '/workspace')).toBeUndefined();
  }
  expect(parseAcpApproval(request, 'relative')).toBeUndefined();
});
