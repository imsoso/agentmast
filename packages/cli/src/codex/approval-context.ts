import { isAbsolute } from 'node:path';

// Callers establish thread and turn ownership and only approve contexts that
// the authenticated channel can display without truncation.
const MAX_CONTEXT_BYTES = 128 * 1024;
const MAX_CHANGES = 128;
const protocols = new Set(['http', 'https', 'socks5Tcp', 'socks5Udp']);
const decisions = new Set(['accept', 'acceptForSession', 'decline', 'cancel']);
const commandFields = new Set(['kind', 'threadId', 'turnId', 'itemId', 'startedAtMs', 'approvalId', 'environmentId', 'reason', 'networkApprovalContext', 'command', 'cwd', 'commandActions', 'additionalPermissions', 'proposedExecpolicyAmendment', 'proposedNetworkPolicyAmendments', 'availableDecisions']);

type RecordValue = Record<string, unknown>;
type Choice = 'accept' | 'acceptForSession' | 'decline' | 'cancel';
type Identity = { threadId: string; turnId: string; itemId: string };
export type CommandReview = Identity & {
  kind: 'command';
  command?: string;
  cwd?: string;
  environmentId?: 'local';
  /** Exact upstream-offered command prefix, never supplied by a client. */
  execPolicyPrefix?: string[];
  reason?: string;
  network?: { host: string; protocol: string };
  /** False means even a renderer capable of displaying this view cannot approve. */
  contextComplete: boolean;
  available: Choice[];
};
export type FileReview = Identity & {
  kind: 'file';
  changes: Array<{ path: string; operation: 'add' | 'delete' | 'update'; movePath?: string; diff: string }>;
  contextComplete: boolean;
  available: Array<'accept' | 'acceptForSession' | 'decline'>;
  reason?: string;
};

function object(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
}
function string(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function identity(value: RecordValue): Identity {
  if (!string(value.threadId) || !string(value.turnId) || !string(value.itemId)
    || [value.threadId, value.turnId, value.itemId].some(id => id.length > 512)) throw new Error('Invalid approval identity');
  return { threadId: value.threadId, turnId: value.turnId, itemId: value.itemId };
}
function withinLimit(value: unknown): boolean {
  try { return Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_CONTEXT_BYTES; } catch { return false; }
}

/** Decisions not explicitly provided by the server are intentionally unavailable. */
export function parseCommandApproval(params: unknown): CommandReview {
  const value = object(params);
  if (!value) throw new Error('Invalid command approval');
  const ids = identity(value);
  const view: CommandReview = { ...ids, kind: 'command', contextComplete: true, available: [] };
  if (value.kind !== 'command' || Object.keys(value).some(key => !commandFields.has(key))) view.contextComplete = false;
  if (string(value.command)) view.command = value.command; else view.contextComplete = false;
  if (string(value.cwd)) view.cwd = value.cwd; else view.contextComplete = false;
  if (value.reason !== undefined && value.reason !== null) {
    if (typeof value.reason === 'string' && value.reason.length <= 2000) view.reason = value.reason;
    else view.contextComplete = false;
  }
  if (value.networkApprovalContext !== undefined && value.networkApprovalContext !== null) {
    const network = object(value.networkApprovalContext);
    if (network && string(network.host) && typeof network.protocol === 'string' && protocols.has(network.protocol)
      && Object.keys(network).every(key => key === 'host' || key === 'protocol')) {
      view.network = { host: network.host, protocol: network.protocol };
    } else view.contextComplete = false;
  }
  // Permission overlays require their own complete presentation and validation.
  if (value.additionalPermissions !== undefined && value.additionalPermissions !== null) view.contextComplete = false;
  if (value.environmentId === 'local') view.environmentId = 'local';
  else if (value.environmentId !== undefined && value.environmentId !== null) view.contextComplete = false;
  if (!withinLimit(value)) view.contextComplete = false;
  if (Array.isArray(value.availableDecisions)) {
    view.available = [...new Set(value.availableDecisions.filter((v): v is Choice => typeof v === 'string' && decisions.has(v)))];
    if (!view.contextComplete || !view.cwd || !isAbsolute(view.cwd)
      || [view.command, view.cwd, view.reason, view.network?.host].some(part => part !== undefined && /[\p{Cc}\p{Cf}]/u.test(part))) {
      view.available = view.available.filter(choice => choice !== 'acceptForSession');
    }
    const prefix = value.proposedExecpolicyAmendment;
    if (view.contextComplete && !view.network && !!view.cwd && isAbsolute(view.cwd)
      && [view.command, view.cwd, view.reason].every(part => part === undefined || !/[\p{Cc}\p{Cf}]/u.test(part))
      && Array.isArray(prefix) && prefix.length > 0 && prefix.length <= 32
      && prefix.every(part => typeof part === 'string' && part.length > 0 && part.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(part))
      && Buffer.byteLength(JSON.stringify(prefix)) <= 2000) {
      const matches = value.availableDecisions.filter(decision => {
        const outer = object(decision);
        if (!outer || Object.keys(outer).length !== 1) return false;
        const amendment = object(outer.acceptWithExecpolicyAmendment);
        return !!amendment && Object.keys(amendment).length === 1
          && JSON.stringify(amendment.execpolicy_amendment) === JSON.stringify(prefix);
      });
      if (matches.length === 1) view.execPolicyPrefix = [...prefix];
    }
  }
  return view;
}

/**
 * The presentation proof is produced by a trusted channel adapter, not by a
 * browser or Telegram callback. It must describe this exact, untruncated view.
 */
export function commandDecision(view: CommandReview, decision: unknown, presented: { complete: boolean; sessionScope: boolean; persistentPrefix?: boolean }): { decision: Choice | { acceptWithExecpolicyAmendment: { execpolicy_amendment: string[] } } } | undefined {
  if (decision === 'acceptPrefix') {
    if (!view.contextComplete || !presented.complete || !presented.persistentPrefix || !view.execPolicyPrefix?.length) return;
    return { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: [...view.execPolicyPrefix] } } };
  }
  if (typeof decision !== 'string' || !view.available.includes(decision as Choice)) return;
  if (decision === 'accept' || decision === 'acceptForSession') {
    if (!view.contextComplete || !presented.complete || (decision === 'acceptForSession' && !presented.sessionScope)) return;
  }
  return { decision: decision as Choice };
}

/** Reject incomplete hunks and unknown diff syntax instead of guessing. */
function completeUnifiedDiff(diff: string): boolean {
  if (!diff.endsWith('\n')) return false;
  const lines = diff.slice(0, -1).split('\n');
  let remainingOld = 0, remainingNew = 0, sawHunk = false;
  for (const line of lines) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(line);
    if (header) {
      if (sawHunk && (remainingOld !== 0 || remainingNew !== 0)) return false;
      remainingOld = header[2] === undefined ? 1 : Number(header[2]);
      remainingNew = header[4] === undefined ? 1 : Number(header[4]);
      if (!Number.isSafeInteger(remainingOld) || !Number.isSafeInteger(remainingNew) || remainingOld + remainingNew > 200_000) return false;
      sawHunk = true;
      continue;
    }
    if (!sawHunk) return false;
    if (line === '\\ No newline at end of file') continue;
    if (line.startsWith(' ')) { remainingOld--; remainingNew--; }
    else if (line.startsWith('-')) remainingOld--;
    else if (line.startsWith('+')) remainingNew--;
    else return false;
    if (remainingOld < 0 || remainingNew < 0) return false;
  }
  return sawHunk && remainingOld === 0 && remainingNew === 0;
}

/** Match a version-verified fileChange item and keep all review text intact. */
export function parseFileApproval(params: unknown, itemEvent: unknown, verified = false, extended = false): FileReview {
  const value = object(params);
  if (!value) throw new Error('Invalid file approval');
  const ids = identity(value);
  const view: FileReview = { ...ids, kind: 'file', changes: [], contextComplete: false, available: verified ? ['decline'] : [] };
  if (typeof value.reason === 'string' && value.reason.length <= 2000) view.reason = value.reason;
  const event = object(itemEvent);
  const item = object(event?.item);
  if (!verified || Object.keys(value).some(key => !['threadId', 'turnId', 'itemId', 'startedAtMs', 'reason', 'grantRoot'].includes(key))
    || (value.reason !== undefined && value.reason !== null && (typeof value.reason !== 'string' || value.reason.length > 2000))
    || (value.grantRoot !== undefined && value.grantRoot !== null)
    || !event || event.threadId !== ids.threadId || event.turnId !== ids.turnId || !item
    || item.type !== 'fileChange' || item.id !== ids.itemId || item.status !== 'inProgress' || !Array.isArray(item.changes)
    || !item.changes.length || item.changes.length > MAX_CHANGES || !withinLimit(item) || !withinLimit(value)) return view;
  const paths = new Set<string>();
  let extendedOperation = false;
  for (const raw of item.changes) {
    const change = object(raw);
    const kind = object(change?.kind);
    if (!change || Object.keys(change).some(key => !['path', 'kind', 'diff'].includes(key))
      || !string(change.path) || change.path.length > 4096 || paths.has(change.path) || typeof change.diff !== 'string' || !kind) return { ...view, changes: [] };
    paths.add(change.path);
    if (kind.type === 'add' || kind.type === 'delete') {
      if (!extended || !isAbsolute(change.path) || /[\p{Cc}\p{Cf}]/u.test(change.path) || Object.keys(kind).some(key => key !== 'type') || !change.diff || !change.diff.endsWith('\n') || change.diff.includes('\0')) return { ...view, changes: [] };
      view.changes.push({ path: change.path, operation: kind.type, diff: change.diff });
      extendedOperation = true;
    } else if (kind.type === 'update' && Object.keys(kind).every(key => ['type', 'move_path'].includes(key))) {
      if (kind.move_path === null || kind.move_path === undefined) {
        if (!completeUnifiedDiff(change.diff)) return { ...view, changes: [] };
        view.changes.push({ path: change.path, operation: 'update', diff: change.diff });
      } else {
        const target = kind.move_path;
        if (!extended || !isAbsolute(change.path) || /[\p{Cc}\p{Cf}]/u.test(change.path) || !string(target) || !isAbsolute(target) || /[\p{Cc}\p{Cf}]/u.test(target) || target.length > 4096 || target === change.path || paths.has(target)) return { ...view, changes: [] };
        const suffix = `\n\nMoved to: ${target}`;
        if (!change.diff.endsWith(suffix) || !completeUnifiedDiff(change.diff.slice(0, -suffix.length))) return { ...view, changes: [] };
        paths.add(target);
        view.changes.push({ path: change.path, operation: 'update', movePath: target, diff: change.diff.slice(0, -suffix.length) });
        extendedOperation = true;
      }
    } else return { ...view, changes: [] };
  }
  view.contextComplete = true;
  view.available = extendedOperation ? ['accept', 'decline'] : ['accept', 'acceptForSession', 'decline'];
  return view;
}
