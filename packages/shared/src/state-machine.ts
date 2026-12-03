import { TOKEN_FIELDS, type AgentEvent, type Session, type SessionStatus } from './types.js';

const TERMINAL: SessionStatus[] = ['done'];

export function createSession(ev: AgentEvent): Session {
  return {
    id: ev.sessionId,
    kind: ev.kind,
    title: ev.title ?? ev.sessionId.slice(0, 8),
    cwd: ev.cwd ?? '',
    status: 'idle',
    startedAt: ev.ts,
    lastEventAt: ev.ts,
    pendingApprovalIds: [],
    tokens: {},
  };
}

export function describeTool(tool: AgentEvent['tool']): string | undefined {
  if (!tool) return undefined;
  const input = (tool.input ?? {}) as Record<string, unknown>;
  if (typeof input.command === 'string') return `${tool.name}: ${input.command}`;
  const p = input.file_path ?? input.path ?? input.pattern;
  if (typeof p === 'string') return `${tool.name} ${p}`;
  return tool.name;
}

/**
 * Pure reducer: given previous session (or undefined) and an event, return the next session.
 * See docs/architecture.md for the state diagram.
 */
export function reduceSession(prev: Session | undefined, ev: AgentEvent): Session {
  const base = prev ?? createSession(ev);
  const backgroundUpdate = ev.type === 'reply_preview' || ev.type === 'input_status' || ev.type === 'usage' && ev.usageMode === 'total';
  const s: Session = {
    ...base,
    tokens: { ...base.tokens },
    pendingApprovalIds: [...base.pendingApprovalIds],
    lastEventAt: backgroundUpdate ? base.lastEventAt : Math.max(base.lastEventAt, ev.ts),
  };
  if (ev.title) s.title = ev.title;
  if (ev.cwd) s.cwd = ev.cwd;

  // A finished session only revives on a new session_start.
  if (TERMINAL.includes(s.status) && ev.type !== 'session_start' && ev.type !== 'usage' && ev.type !== 'reply_preview') return s;

  if (ev.type === 'stop' || ev.type === 'reply_preview') {
    const preview = replyExcerpt(ev.replyPreview);
    if (preview) s.lastReply = preview;
  }

  switch (ev.type) {
    case 'session_start':
      s.status = 'idle';
      s.pendingApprovalIds = [];
      delete s.nativeApprovalPending;
      break;
    case 'prompt':
      if (s.status !== 'waiting_approval') {
        s.status = 'running';
        delete s.nativeApprovalPending;
      }
      if (ev.text) s.lastAction = `Prompt: ${truncate(ev.text, 80)}`;
      break;
    case 'tool_pre':
      if (s.status !== 'waiting_approval') {
        s.status = 'running';
        delete s.nativeApprovalPending;
      }
      s.lastAction = describeTool(ev.tool) ?? s.lastAction;
      break;
    case 'tool_post':
      if (s.status !== 'waiting_approval') {
        s.status = 'running';
        delete s.nativeApprovalPending;
      }
      s.lastAction ??= describeTool(ev.tool);
      break;
    case 'approval_request':
      if (ev.approvalId && !s.pendingApprovalIds.includes(ev.approvalId)) {
        s.pendingApprovalIds.push(ev.approvalId);
        s.status = 'waiting_approval';
      }
      if (ev.tool) s.lastAction = describeTool(ev.tool) ?? s.lastAction;
      break;
    case 'approval_resolved':
      if (ev.approvalId && s.pendingApprovalIds.includes(ev.approvalId)) {
        s.pendingApprovalIds = s.pendingApprovalIds.filter(id => id !== ev.approvalId);
        if (ev.approvalFallback) s.nativeApprovalPending = true;
        if (!s.pendingApprovalIds.length) s.status = s.nativeApprovalPending ? 'waiting_terminal' : 'running';
        if (ev.text) s.lastAction = ev.text;
      }
      break;
    case 'notify':
      s.lastAction = ev.text ?? describeTool(ev.tool) ?? s.lastAction;
      if (ev.notifyKind === 'permission_prompt') {
        s.nativeApprovalPending = true;
        if (s.status !== 'waiting_approval') s.status = 'waiting_terminal';
      }
      else if (ev.notifyKind === 'idle_prompt' && s.status === 'idle') s.status = 'waiting_input';
      break;
    case 'stop':
      if (!s.pendingApprovalIds.length) {
        s.status = 'turn_done';
        delete s.nativeApprovalPending;
        if (ev.text) s.lastAction = ev.text;
      }
      break;
    case 'interrupt':
      if (s.status === 'running' || s.status === 'waiting_terminal') {
        s.status = 'waiting_input';
        delete s.nativeApprovalPending;
        if (ev.text) s.lastAction = ev.text;
      }
      break;
    case 'session_end':
      s.status = 'done';
      s.pendingApprovalIds = [];
      delete s.nativeApprovalPending;
      delete s.pendingInputCount;
      break;
    case 'input_status': {
      const count = ev.pendingInputCount ?? 0;
      if (s.kind === 'codex' && Number.isSafeInteger(count) && count > 0) s.pendingInputCount = count;
      else delete s.pendingInputCount;
      break;
    }
    case 'usage':
      if (ev.usage) {
        if (ev.usageMode === 'total') s.tokens = {};
        for (const field of TOKEN_FIELDS) {
          const count = ev.usage[field];
          if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) {
            s.tokens[field] = (s.tokens[field] ?? 0) + count;
          }
        }
      }
      break;
  }
  return s;
}

function truncate(t: string, n: number) {
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

export function replyExcerpt(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.replace(/\s+/g, ' ').trim();
  if (text) return truncate(text, 360);
}
