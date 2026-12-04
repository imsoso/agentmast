import { isAbsolute } from 'node:path';

/** Parsed ACP requests remain native unless their full operation can be reviewed. */
export type AcpApproval = {
  sessionId: string;
  cwd: string;
  toolCallId: string;
  title: string;
  kind: string;
  detail: string;
  allowOnce: { id: string; name: string };
  rejectOnce: { id: string; name: string };
};

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const safe = (value: unknown, max: number): value is string => typeof value === 'string' && !!value && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);

/** Preserve original option IDs; remembered options are intentionally never selected here. */
export function parseAcpApproval(params: unknown, cwd: unknown): AcpApproval | undefined {
  if (!safe(cwd, 4096) || !isAbsolute(cwd)) return;
  if (!object(params) || !safe(params.sessionId, 512) || !object(params.toolCall) || !Array.isArray(params.options) || params.options.length > 16) return;
  const call = params.toolCall;
  if (!safe(call.toolCallId, 512) || !safe(call.title, 512) || !safe(call.kind, 64)
    || !['read','edit','delete','move','search','execute','fetch','other'].includes(call.kind)
    || (call.status !== undefined && call.status !== null && call.status !== 'pending')
    || (call.sessionUpdate !== undefined && call.sessionUpdate !== 'tool_call' && call.sessionUpdate !== 'tool_call_update')
    || !Object.hasOwn(call, 'rawInput') || call.rawInput === null || call.rawInput === undefined) return;
  // Unknown operation fields or an incomplete JSON representation must remain native.
  if (Object.keys(params).some(key => !['sessionId','toolCall','options'].includes(key))
    || Object.keys(call).some(key => !['sessionUpdate','toolCallId','title','kind','status','rawInput','args','locations','content','name'].includes(key))) return;
  try { if (call.args !== undefined && JSON.stringify(call.args) !== JSON.stringify(call.rawInput)) return; } catch { return; }
  let detail: string;
  try { detail = JSON.stringify(call, null, 2); } catch { return; }
  if (!detail || Buffer.byteLength(detail) > 16_000 || /[\p{Cf}]/u.test(detail)) return;
  const ids = new Set<string>();
  const options: Array<{ id: string; name: string; kind: string }> = [];
  for (const option of params.options) {
    if (!object(option) || Object.keys(option).some(key => !['optionId','name','kind'].includes(key))
      || !safe(option.optionId, 512) || !safe(option.name, 256) || !safe(option.kind, 64) || ids.has(option.optionId)) return;
    ids.add(option.optionId); options.push({ id:option.optionId, name:option.name, kind:option.kind });
  }
  const allow = options.filter(option => option.kind === 'allow_once');
  const reject = options.filter(option => option.kind === 'reject_once');
  if (allow.length !== 1 || reject.length !== 1) return;
  detail = `Working directory: ${cwd}\n\n${detail}\n\nUpstream single-use options:\nApprove: ${allow[0].name}\nReject: ${reject[0].name}`;
  return { sessionId:params.sessionId, cwd, toolCallId:call.toolCallId, title:call.title, kind:call.kind, detail, allowOnce:allow[0], rejectOnce:reject[0] };
}
