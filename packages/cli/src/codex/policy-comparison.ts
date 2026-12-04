import { isAbsolute } from 'node:path';

/** A read-only comparison, not an authorization to enable managed sessions. */
export type PolicySnapshot = {
  version: string;
  cwd: string;
  /** `config/read` response, obtained with includeLayers and this exact cwd. */
  configRead: unknown;
  /** `configRequirements/read` response from the same process. */
  requirementsRead: unknown;
};
export type PolicyComparison = 'mismatch' | 'incomplete' | 'matched-unverified';

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

// Canonicalize JSON without logging or retaining the configuration. Reject
// values that JSON.stringify would silently drop and reject excessive nesting.
function canonical(value: unknown, depth = 0): string {
  if (depth > 32) throw new Error('Too deeply nested');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonical(item, depth + 1)).join(',')}]`;
  const obj = record(value);
  if (!obj || Object.getPrototypeOf(obj) !== Object.prototype) throw new Error('Invalid JSON');
  return `{${Object.keys(obj).sort().map(key => `${JSON.stringify(key)}:${canonical(obj[key], depth + 1)}`).join(',')}}`;
}

function policy(snapshot: PolicySnapshot): { configRead: unknown; requirementsRead: unknown } | undefined {
  if (typeof snapshot.version !== 'string' || !/^codex(?:-cli)?\s+\d+\.\d+/.test(snapshot.version) || !snapshot.cwd || !isAbsolute(snapshot.cwd)) return;
  const response = record(snapshot.configRead);
  const config = record(response?.config);
  const requirements = record(snapshot.requirementsRead);
  if (!config || !requirements || !Object.hasOwn(requirements, 'requirements')
    || (requirements.requirements !== null && !record(requirements.requirements))
    || config.approval_policy == null || config.approvals_reviewer == null || config.sandbox_mode == null
    || !Array.isArray(response?.layers)) return;
  // Null defaults and unknown variants are not evidence of an effective rule.
  if (!['untrusted', 'on-request', 'never'].includes(String(config.approval_policy))
    || !['user', 'auto_review', 'guardian_subagent'].includes(String(config.approvals_reviewer))
    || !['read-only', 'workspace-write', 'danger-full-access'].includes(String(config.sandbox_mode))) return;
  if (config.sandbox_mode === 'workspace-write' && !record(config.sandbox_workspace_write)) return;
  return { configRead: response, requirementsRead: requirements };
}

export function comparePolicySnapshots(baseline: PolicySnapshot, managed: PolicySnapshot): PolicyComparison {
  const first = policy(baseline), second = policy(managed);
  if (!first || !second) return 'incomplete';
  if (baseline.version !== managed.version || baseline.cwd !== managed.cwd) return 'mismatch';
  try {
    const left = canonical(first), right = canonical(second);
    if (Buffer.byteLength(left) > 1_000_000 || Buffer.byteLength(right) > 1_000_000) return 'incomplete';
    return left === right ? 'matched-unverified' : 'mismatch';
  } catch { return 'incomplete'; }
}
