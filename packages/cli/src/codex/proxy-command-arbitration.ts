import { createHash, randomUUID } from 'node:crypto';
import type { RawData } from 'ws';
import { commandDecision, parseCommandApproval, type CommandReview } from './approval-context.js';
import type { ProxyConnection } from './proxy-transport.js';
import { RequestLifecycle } from './request-lifecycle.js';
import { parsePermissionRequest, permissionDecision, type PermissionReview } from './permission-context.js';

type Id = string | number;
type Review = CommandReview | PermissionReview;
type RecordState = { id: string; rpcId: Id; view: Review; fallback: boolean; nativeAnswered: boolean };
const key = (id: Id) => JSON.stringify(id);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const rpcId = (id: unknown): id is Id => typeof id === 'string' && id.length > 0 && id.length <= 512 || typeof id === 'number' && Number.isSafeInteger(id);
const digest = (view: Review) => createHash('sha256').update(JSON.stringify(view)).digest('hex');

/** Command-only interception. Unknown RPCs and unsupported approval types remain native. */
export function attachCommandArbitration(connection: ProxyConnection, options: {
  publish: (approval: { id: string; view: Review; contextHash: string }) => void;
  changed: (id: string, phase: string) => void;
  timeoutMs?: number;
}) {
  const generation = randomUUID();
  const requests = new Map<string, RecordState>();
  const byApproval = new Map<string, RecordState>();
  let closed = false;
  let initializeId: Id | undefined;
  let experimental = false;
  let verifiedPermissions = false;
  let verifiedPermissionSession = false;
  const lifecycle = new RequestLifecycle({
    reconnectMs: 5000, settleMs: 5000,
    // An expired remote offer falls back to the still-open native prompt.
    expire: upstream => {
      const request = requests.get(key(upstream.requestId));
      if (request) request.fallback = true;
      lifecycle.resolved(generation, upstream.requestId, upstream.threadId);
    },
    recycle: () => connection.close(),
    changed: (id, phase) => {
      if (phase !== 'pending') options.changed(id, phase);
    },
  });
  connection.onClose = () => {
    if (closed) return;
    closed = true;
    lifecycle.close();
    requests.clear(); byApproval.clear();
  };
  connection.onMessage = (direction: 'client' | 'upstream', data: RawData, binary: boolean) => {
    if (binary) return;
    let msg: unknown;
    try { msg = JSON.parse(Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data)]).toString('utf8')); } catch { return; }
    if (!object(msg)) return;
    if (direction === 'client' && msg.method === 'initialize' && rpcId(msg.id)) {
      initializeId = msg.id;
      experimental = object(msg.params) && object(msg.params.capabilities) && msg.params.capabilities.experimentalApi === true;
    }
    if (direction === 'upstream' && initializeId !== undefined && msg.id === initializeId && object(msg.result)) {
      const agent = msg.result.userAgent;
      verifiedPermissions = experimental && typeof agent === 'string' && /(?:^|[^a-zA-Z0-9.-])(?:0\.171\.0-alpha\.13\.2|0\.173\.0-alpha\.4\.1)(?:$|[^a-zA-Z0-9.-])/.test(agent);
      verifiedPermissionSession = experimental && typeof agent === 'string' && /(?:^|[^a-zA-Z0-9.-])0\.173\.0-alpha\.4\.1(?:$|[^a-zA-Z0-9.-])/.test(agent);
      initializeId = undefined;
    }
    if (direction === 'upstream' && (msg.method === 'item/commandExecution/requestApproval' || (verifiedPermissions && msg.method === 'item/permissions/requestApproval')) && rpcId(msg.id)) {
      let view: Review;
      try { view = msg.method === 'item/commandExecution/requestApproval' ? parseCommandApproval(msg.params) : parsePermissionRequest(msg.params, true, verifiedPermissionSession); } catch { return; }
      if (view.kind === 'permission' && !view.contextComplete) return;
      if (requests.has(key(msg.id)) || requests.size >= 4096) throw new Error('Duplicate or excessive approval request');
      const id = lifecycle.create({ generation, requestId: msg.id, threadId: view.threadId, turnId: view.turnId }, options.timeoutMs ?? 120_000, ['terminal']);
      const record: RecordState = { id, rpcId: msg.id, view, fallback: false, nativeAnswered: false };
      requests.set(key(msg.id), record); byApproval.set(id, record);
      // The native prompt must exist before any synchronous remote callback can win.
      if (!connection.sendClient(JSON.stringify(msg))) throw new Error('Native client disconnected');
      try { options.publish({ id, view: structuredClone(view), contextHash: digest(view) }); } catch { /* native prompt remains usable */ }
      return false;
    }
    if (direction === 'upstream' && msg.method === 'serverRequest/resolved' && object(msg.params) && rpcId(msg.params.requestId)) {
      const record = requests.get(key(msg.params.requestId));
      if (record && msg.params.threadId === record.view.threadId) {
        record.fallback = false;
        lifecycle.resolved(generation, record.rpcId, record.view.threadId);
      }
      return;
    }
    if (direction === 'upstream' && msg.method === 'turn/completed' && object(msg.params) && typeof msg.params.threadId === 'string' && object(msg.params.turn) && typeof msg.params.turn.id === 'string') {
      for (const record of requests.values()) if (record.view.threadId === msg.params.threadId && record.view.turnId === msg.params.turn.id) record.fallback = false;
      lifecycle.turnCompleted(generation, msg.params.threadId, msg.params.turn.id);
      return;
    }
    if (direction === 'client' && msg.method === undefined && rpcId(msg.id) && ('result' in msg || 'error' in msg)) {
      const record = requests.get(key(msg.id));
      if (!record) return;
      if (record.fallback && !record.nativeAnswered) {
        record.nativeAnswered = true;
        if (!connection.sendUpstream(JSON.stringify(msg))) throw new Error('Upstream disconnected');
      } else if (!record.fallback) {
        lifecycle.submitUpstream(generation, record.rpcId, record.view.threadId, () => {
          if (!connection.sendUpstream(JSON.stringify(msg))) throw new Error('Upstream disconnected');
        });
      }
      return false;
    }
  };
  return {
    /** Only a trusted channel adapter can assert a complete presentation. */
    decide(id: string, decision: unknown, contextHash: string, selection?: unknown, scope?: unknown): string {
      const record = byApproval.get(id);
      if (closed || !record || record.fallback || digest(record.view) !== contextHash) return 'not_found';
      const result = record.view.kind === 'command'
        ? selection === undefined && scope === undefined ? commandDecision(record.view, decision, { complete: true, sessionScope: true, persistentPrefix: true }) : undefined
        : permissionDecision(record.view, decision, selection, scope);
      if (!result) return 'invalid';
      return lifecycle.submit(id, () => {
        if (!connection.sendUpstream(JSON.stringify({ id: record.rpcId, result }))) throw new Error('Upstream disconnected');
      });
    },
  };
}
