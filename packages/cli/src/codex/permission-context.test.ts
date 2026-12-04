import { describe, expect, it } from 'vitest';
import { parsePermissionRequest, permissionDecision } from './permission-context.js';

const request = { threadId:'thread', turnId:'turn', itemId:'item', cwd:'/workspace', environmentId:'local', reason:'Need access', permissions:{ network:{enabled:true}, fileSystem:{read:['/workspace/a'],write:['/workspace/b'],entries:[{path:{type:'path',path:'/workspace/a'},access:'read'}]} } };

describe('Codex permission request', () => {
  it('deduplicates representations and grants only selected requested permissions for this turn', () => {
    const view = parsePermissionRequest(request, true, true);
    expect(view.contextComplete).toBe(true);
    expect(view.choices).toEqual([{id:'network',kind:'network'},{id:'read:1',kind:'read',path:'/workspace/a'},{id:'write:2',kind:'write',path:'/workspace/b'}]);
    expect(permissionDecision(view, 'grant', ['read:1'], 'turn')).toEqual({permissions:{fileSystem:{read:['/workspace/a'],write:null}},scope:'turn'});
    expect(permissionDecision(view, 'decline', undefined, undefined)).toEqual({permissions:{},scope:'turn'});
    expect(permissionDecision(view, 'grant', ['network','read:1'], 'session')).toEqual({permissions:{network:{enabled:true},fileSystem:{read:['/workspace/a'],write:null}},scope:'session'});
    expect(permissionDecision(view, 'grant', ['network'], 'forever')).toBeUndefined();
    expect(permissionDecision(parsePermissionRequest(request, true), 'grant', ['network'], 'session')).toBeUndefined();
    expect(permissionDecision(view, 'grant', ['write:99'], 'turn')).toBeUndefined();
    expect(permissionDecision(view, 'grant', ['read:1','read:1'], 'turn')).toBeUndefined();
  });
  it('refuses grants for unknown versions, globs, denies and unexpected fields', () => {
    expect(parsePermissionRequest(request, false).available).toEqual([]);
    for (const fs of [
      {read:['relative'],write:null},
      {read:null,write:null,entries:[{path:{type:'glob_pattern',pattern:'**'},access:'read'}]},
      {read:null,write:null,entries:[{path:{type:'path',path:'/workspace/a'},access:'deny'}]},
      {read:['/workspace/a'],write:null,globScanMaxDepth:2},
    ]) {
      const view = parsePermissionRequest({ ...request, permissions:{network:null,fileSystem:fs} }, true);
      expect(view.contextComplete).toBe(false);
      expect(permissionDecision(view, 'grant', ['read:0'], 'turn')).toBeUndefined();
      expect(permissionDecision(view, 'decline', undefined, undefined)).toEqual({permissions:{},scope:'turn'});
    }
  });
});
