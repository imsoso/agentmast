// This adapter is not connected to a client. Callers must establish thread and
// turn ownership and prove that the entire returned view was displayed.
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
    if (typeof value.reason === 'string') view.reason = value.reason;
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
  if (value.environmentId !== undefined && value.environmentId !== null) view.contextComplete = false;
  if (!withinLimit(value)) view.contextComplete = false;
  if (Array.isArray(value.availableDecisions)) {
    view.available = [...new Set(value.availableDecisions.filter((v): v is Choice => typeof v === 'string' && decisions.has(v)))];
  }
  return view;
}

/**
 * The presentation proof is produced by a trusted channel adapter, not by a
 * browser or Telegram callback. It must describe this exact, untruncated view.
 */
export function commandDecision(view: CommandReview, decision: unknown, presented: { complete: boolean; sessionScope: boolean }): { decision: Choice } | undefined {
  if (typeof decision !== 'string' || !view.available.includes(decision as Choice)) return;
  if (decision === 'accept' || decision === 'acceptForSession') {
    if (!view.contextComplete || !presented.complete || (decision === 'acceptForSession' && !presented.sessionScope)) return;
  }
  return { decision: decision as Choice };
}

/** Match the fileChange item to the request before constructing a view. */
export function parseFileApproval(params: unknown, itemEvent: unknown): FileReview {
  const value = object(params);
  if (!value) throw new Error('Invalid file approval');
  const ids = identity(value);
  const view: FileReview = { ...ids, kind: 'file', changes: [], contextComplete: false };
  const event = object(itemEvent);
  const item = object(event?.item);
  if (!event || event.threadId !== ids.threadId || event.turnId !== ids.turnId || !item
    || item.type !== 'fileChange' || item.id !== ids.itemId || !Array.isArray(item.changes)
    || !item.changes.length || item.changes.length > MAX_CHANGES || !withinLimit(item)) return view;
  for (const raw of item.changes) {
    const change = object(raw);
    const kind = object(change?.kind);
    if (!change || !string(change.path) || typeof change.diff !== 'string' || !change.diff || !kind
      || (kind.type !== 'add' && kind.type !== 'delete' && kind.type !== 'update')) return { ...view, changes: [] };
    if (kind.type === 'update' && kind.move_path !== null && kind.move_path !== undefined && !string(kind.move_path)) return { ...view, changes: [] };
    const movePath = typeof kind.move_path === 'string' ? kind.move_path : undefined;
    view.changes.push({ path: change.path, operation: kind.type, ...(movePath ? { movePath } : {}), diff: change.diff });
  }
  // The installed protocol has not yet established how to detect a truncated
  // diff or the default file decisions, so no file approval is enabled here.
  return view;
}
