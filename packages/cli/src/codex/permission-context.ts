import { isAbsolute } from 'node:path';

type Obj = Record<string, unknown>;
export type PermissionChoice = { id: string; kind: 'network' | 'read' | 'write'; path?: string };
export type PermissionReview = {
  kind: 'permission'; threadId: string; turnId: string; itemId: string;
  cwd?: string; environmentId?: string; reason?: string;
  choices: PermissionChoice[]; contextComplete: boolean; available: Array<'grant' | 'decline'>;
  sessionAvailable?: boolean;
};
function object(value: unknown): Obj | undefined { return value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined; }
function safeText(value: unknown, max: number): value is string {
  return typeof value === 'string' && !!value && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
}

/** Treat unknown permissions and representations as incomplete, never as an empty request. */
export function parsePermissionRequest(params: unknown, verified: boolean, sessionVerified = false): PermissionReview {
  const p = object(params);
  if (!p || !safeText(p.threadId, 512) || !safeText(p.turnId, 512) || !safeText(p.itemId, 512)) throw new Error('Invalid permission identity');
  const view: PermissionReview = { kind:'permission', threadId:p.threadId, turnId:p.turnId, itemId:p.itemId, choices:[], contextComplete:false, available:verified ? ['decline'] : [] };
  if (!verified || Object.keys(p).some(key => !['threadId','turnId','itemId','startedAtMs','environmentId','cwd','reason','permissions'].includes(key))) return view;
  if (!safeText(p.cwd, 4096) || !isAbsolute(p.cwd)
    || (p.environmentId !== null && p.environmentId !== undefined && !safeText(p.environmentId, 512))
    || (p.reason !== null && p.reason !== undefined && (typeof p.reason !== 'string' || p.reason.length > 2000))) return view;
  view.cwd = p.cwd;
  if (typeof p.environmentId === 'string') view.environmentId = p.environmentId;
  if (typeof p.reason === 'string') view.reason = p.reason;
  const requested = object(p.permissions);
  if (!requested || Object.keys(requested).some(key => !['network','fileSystem'].includes(key))) return view;
  try { if (Buffer.byteLength(JSON.stringify(p)) > 128 * 1024) return view; } catch { return view; }
  const choices: PermissionChoice[] = [];
  if (requested.network !== null && requested.network !== undefined) {
    const network = object(requested.network);
    if (!network || Object.keys(network).some(key => key !== 'enabled')
      || ![true, false, null].includes(network.enabled as boolean | null)) return view;
    if (network.enabled === true) choices.push({ id:'network', kind:'network' });
  }
  const seen = new Set<string>();
  const add = (kind: 'read' | 'write', path: unknown): boolean => {
    if (!safeText(path, 4096) || !isAbsolute(path)) return false;
    const key = JSON.stringify([kind, path]);
    if (!seen.has(key)) { seen.add(key); choices.push({ id:`${kind}:${choices.length}`, kind, path }); }
    return choices.length <= 32;
  };
  if (requested.fileSystem !== null && requested.fileSystem !== undefined) {
    const fs = object(requested.fileSystem);
    if (!fs || Object.keys(fs).some(key => !['read','write','entries','globScanMaxDepth'].includes(key))
      || (fs.globScanMaxDepth !== null && fs.globScanMaxDepth !== undefined)) return view;
    for (const kind of ['read','write'] as const) {
      const paths = fs[kind];
      if (paths === null || paths === undefined) continue;
      if (!Array.isArray(paths) || paths.length > 32 || paths.some(path => !add(kind, path))) return view;
    }
    if (fs.entries !== null && fs.entries !== undefined) {
      if (!Array.isArray(fs.entries) || fs.entries.length > 32) return view;
      for (const raw of fs.entries) {
        const entry = object(raw), path = object(entry?.path);
        if (!entry || Object.keys(entry).some(key => !['path','access'].includes(key))
          || (entry.access !== 'read' && entry.access !== 'write') || !path
          || Object.keys(path).some(key => !['type','path'].includes(key)) || path.type !== 'path' || !add(entry.access, path.path)) return view;
      }
    }
  }
  if (!choices.length) return view;
  view.choices = choices;
  view.contextComplete = true;
  if (sessionVerified) view.sessionAvailable = true;
  view.available = ['grant','decline'];
  return view;
}

/** Selection IDs are looked up in the original request; paths are never accepted from clients. */
export function permissionDecision(view: PermissionReview, decision: unknown, selection: unknown, scope: unknown): { permissions: Obj; scope: 'turn' | 'session' } | undefined {
  if (decision === 'decline' && view.available.includes('decline')) return { permissions:{}, scope:'turn' };
  if (decision !== 'grant' || !view.contextComplete || !view.available.includes('grant') || (scope !== 'turn' && (scope !== 'session' || !view.sessionAvailable))
    || !Array.isArray(selection) || !selection.length || selection.length > view.choices.length
    || selection.some(id => typeof id !== 'string') || new Set(selection).size !== selection.length) return;
  const selected = selection.map(id => view.choices.find(choice => choice.id === id));
  if (selected.some(choice => !choice)) return;
  const read = selected.filter(choice => choice?.kind === 'read').map(choice => choice!.path!);
  const write = selected.filter(choice => choice?.kind === 'write').map(choice => choice!.path!);
  const permissions: Obj = {};
  if (selected.some(choice => choice?.kind === 'network')) permissions.network = { enabled:true };
  if (read.length || write.length) permissions.fileSystem = { read:read.length ? read : null, write:write.length ? write : null };
  return { permissions, scope };
}
