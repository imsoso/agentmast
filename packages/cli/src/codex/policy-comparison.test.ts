import { describe, expect, it } from 'vitest';
import { comparePolicySnapshots, type PolicySnapshot } from './policy-comparison.js';

const base: PolicySnapshot = {
  version: 'codex-cli 0.171.0-alpha.13.2', cwd: '/workspace',
  configRead: { config: { approval_policy: 'on-request', approvals_reviewer: 'auto_review', sandbox_mode: 'workspace-write', sandbox_workspace_write: { writable_roots: [], network_access: false, exclude_tmpdir_env_var: false, exclude_slash_tmp: false } }, layers: [] },
  requirementsRead: { requirements: { allowedApprovalPolicies: ['on-request'], network: null } },
};
const copy = (): PolicySnapshot => structuredClone(base);

describe('Codex policy snapshot comparison', () => {
  it('can report equal snapshots for any valid Codex CLI version without authorizing managed sessions', () => {
    expect(comparePolicySnapshots(base, copy())).toBe('matched-unverified');
    expect(comparePolicySnapshots({ ...copy(), version: 'codex-cli 0.180.0' }, { ...copy(), version: 'codex-cli 0.180.0' })).toBe('matched-unverified');
  });
  it('detects configuration, administrator requirements and workspace differences', () => {
    const config = copy();
    (config.configRead as any).config.sandbox_workspace_write.network_access = true;
    expect(comparePolicySnapshots(base, config)).toBe('mismatch');
    const requirements = copy();
    (requirements.requirementsRead as any).requirements.allowedApprovalPolicies = ['never'];
    expect(comparePolicySnapshots(base, requirements)).toBe('mismatch');
    expect(comparePolicySnapshots(base, { ...copy(), cwd: '/other' })).toBe('mismatch');
  });
  it('fails closed for missing, unknown or non-JSON policy data', () => {
    for (const change of [
      { version: 'unknown' }, { configRead: {} }, { requirementsRead: {} },
      { configRead: { config: { approval_policy: null, approvals_reviewer: 'user', sandbox_mode: 'read-only' }, layers: [] } },
      { configRead: { config: { approval_policy: 'unknown', approvals_reviewer: 'user', sandbox_mode: 'read-only' }, layers: [] } },
    ]) expect(comparePolicySnapshots(base, { ...copy(), ...change })).toBe('incomplete');
    const invalid = copy();
    (invalid.configRead as any).config.unknown = undefined;
    expect(comparePolicySnapshots(base, invalid)).toBe('incomplete');
  });
});
