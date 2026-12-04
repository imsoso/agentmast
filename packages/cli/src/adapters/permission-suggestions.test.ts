import { expect, it } from 'vitest';
import { permissionSuggestions } from './permission-suggestions.js';
import { nativePermissionOutput } from './native-approval.js';
import { nativeApproval } from './native-approval.js';
import { normalizeClaudeHook } from './claude-hooks.js';
import { normalizeZCodeHook } from './zcode-hooks.js';

it('returns only a complete upstream update chosen by its digest', () => {
  const update = { type:'addRules', rules:[{toolName:'Bash',ruleContent:'npm test:*'}], behavior:'allow', destination:'session' };
  const raw = { permission_suggestions:[update] };
  const [suggestion] = permissionSuggestions(raw.permission_suggestions);
  expect(JSON.parse(suggestion.display)).toEqual(update);
  expect(nativePermissionOutput({approvalId:'a',action:'approve',by:'telegram',suggestionId:suggestion.id}, raw)).toEqual({hookSpecificOutput:{hookEventName:'PermissionRequest',decision:{behavior:'allow',updatedPermissions:[update]}}});
  expect(nativePermissionOutput({approvalId:'a',action:'approve',by:'web',suggestionId:'0'.repeat(64)}, raw)).toBeUndefined();
  expect(nativePermissionOutput({approvalId:'a',action:'reject',by:'web',suggestionId:suggestion.id}, raw)).toBeUndefined();
  expect(nativePermissionOutput({approvalId:'a',action:'approve',by:'web',suggestionId:suggestion.id}, {permission_suggestions:[]})).toBeUndefined();
});

it.each(['claude-code', 'zcode'] as const)('preserves suggested updates from the original %s hook payload', origin => {
  const update = {type:'addRules',rules:[{toolName:'Bash',ruleContent:'npm test:*'}],behavior:'allow',destination:'session'};
  const payload = {hook_event_name:'PermissionRequest',session_id:'session',tool_name:'Bash',tool_input:{command:'npm test'},permission_suggestions:[update]};
  const event = origin === 'zcode' ? normalizeZCodeHook('permission-request', payload)! : normalizeClaudeHook('permission-request', payload)!;
  const approval = nativeApproval(event, payload)!;
  expect(approval.permissionSuggestions).toEqual(permissionSuggestions([update]));
});

it('accepts documented permission update shapes and refuses unreviewable or unknown updates', () => {
  const values = [
    {type:'setMode',mode:'acceptEdits',destination:'session'},
    {type:'addDirectories',directories:['/workspace/extra'],destination:'session'},
    {type:'removeRules',behavior:'deny',rules:[{toolName:'Bash',ruleContent:'curl:*'}],destination:'localSettings'},
  ];
  expect(permissionSuggestions(values).map(s => JSON.parse(s.display))).toEqual(values);
  expect(permissionSuggestions([{...values[0],extra:'hidden'}, {...values[1],directories:['/a\n/b']}, {...values[2],destination:'unknown'}, {type:'unknown',destination:'session'}])).toEqual([]);
});
