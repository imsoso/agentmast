import { request } from 'node:http';
import { HOOK_APPROVAL_WAIT_MS } from '../approval-limits.js';
import { readDaemonPort, readToken } from '../local-state.js';
import { normalizeClaudeHook } from './claude-hooks.js';
import { normalizeCodexHook } from './codex-hooks.js';
import { normalizeZCodeHook, zcodeToolIdentity } from './zcode-hooks.js';
import { antigravityHookOutput, normalizeAntigravityHook } from './antigravity-hooks.js';
import { nativeApproval, nativePermissionOutput } from './native-approval.js';

function post(path: '/api/events' | '/api/approvals' | '/api/input-requests', payload: object) {
  const body = JSON.stringify(payload);
  const longPoll = path === '/api/approvals' || path === '/api/input-requests';
  return new Promise<{ status?: number; body: string } | undefined>(resolve => {
    const req = request({
      host: '127.0.0.1',
      port: readDaemonPort(),
      path,
      method: 'POST',
      agent: false,
      signal: AbortSignal.timeout(longPoll ? HOOK_APPROVAL_WAIT_MS : 300),
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'x-agentdeck-token': readToken(),
      },
    }, res => {
      let response = '';
      res.setEncoding('utf8');
      res.on('data', chunk => {
        response += chunk;
        if (response.length > 16_384) res.destroy();
      });
      res.once('end', () => resolve({ status: res.statusCode, body: response }));
    });
    if (longPoll) {
      const connectTimer = setTimeout(() => req.destroy(), 300);
      req.once('socket', socket => socket.once('connect', () => clearTimeout(connectTimer)));
      req.once('close', () => clearTimeout(connectTimer));
    }
    req.once('close', () => resolve(undefined));
    req.once('error', () => resolve(undefined));
    req.end(body);
  });
}

const adapters = {
  codex: normalizeCodexHook,
  zcode: normalizeZCodeHook,
  antigravity: normalizeAntigravityHook,
};

export async function runHook([source, providerArgument, mode]: readonly string[]): Promise<void> {
  const adapter = Object.hasOwn(adapters, source) ? adapters[source as keyof typeof adapters] : undefined;
  const argument = adapter ? providerArgument : source;
  if (!argument) return;
  const normalize = adapter ?? normalizeClaudeHook;

  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 4_000_000) return;
      chunks.push(chunk);
    }
    const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const event = normalize(argument, payload);
    if (!event) return;
    if (event.kind === 'claude-code' && argument === 'pre-tool' && event.tool?.name === 'AskUserQuestion') {
      const fields = payload as Record<string, unknown>;
      const input = fields.tool_input;
      if (input && typeof input === 'object' && !Array.isArray(input)) {
        const original = input as Record<string, unknown>;
        if (!Object.hasOwn(original, 'answers') && typeof fields.tool_use_id === 'string' && fields.tool_use_id.trim() && fields.tool_use_id.length <= 512
          && Array.isArray(original.questions) && Buffer.byteLength(JSON.stringify(original.questions)) <= 32_768) {
          await post('/api/events', typeof fields.transcript_path === 'string' ? { ...event, transcriptPath: fields.transcript_path } : event);
          const response = await post('/api/input-requests', { sessionId: event.sessionId, callId: fields.tool_use_id, questions: original.questions });
          if (response?.status === 200) {
            const result = JSON.parse(response.body) as { answers?: unknown };
            if (Array.isArray(result.answers) && result.answers.length === original.questions.length
              && result.answers.every(answer => typeof answer === 'string' && answer.trim() && answer.length <= 2000)) {
              const answers = result.answers;
              const entries = original.questions.map((question, index) => [question.question, answers[index]]);
              const output = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow',
                updatedInput: { ...original, answers: Object.fromEntries(entries) } } };
              process.stdout.write(JSON.stringify(output) + '\n');
            }
          }
          return;
        }
      }
    }
    // Codex invokes PermissionRequest before its configured reviewer. Its hook
    // payload does not identify that reviewer, which can change during a turn.
    // Never replace the native decision with an AgentMast approval.
    if (argument === 'permission-request' && event.kind === 'codex') {
      event.notifyKind = 'other';
      event.text = 'Approval handled in Codex';
    } else if (argument === 'permission-request' && (mode === 'web-approval' || event.kind === 'claude-code')) {
      const approval = nativeApproval(event, payload);
      const zcodeTool = event.kind === 'zcode' ? zcodeToolIdentity(payload) : undefined;
      if (approval && (event.kind !== 'zcode' || zcodeTool)) {
        const response = await post('/api/approvals', zcodeTool ? { ...approval, zcodeTool } : approval);
        if (response?.status === 204) return;
        if (response?.status === 200) {
          const output = nativePermissionOutput(JSON.parse(response.body), payload);
          if (output) {
            process.stdout.write(JSON.stringify(output) + '\n');
            return;
          }
        }
      }
    }
    const fields = payload as Record<string, unknown>;
    const transcriptPath = event.kind === 'antigravity' ? fields.transcriptPath
      : event.kind === 'claude-code' || event.kind === 'codex' ? fields.transcript_path : undefined;
    await post('/api/events', typeof transcriptPath === 'string' ? { ...event, transcriptPath } : event);
  } catch {
    // An empty response leaves permission decisions with the agent's native flow.
  } finally {
    if (source === 'antigravity') process.stdout.write(JSON.stringify(antigravityHookOutput(argument)) + '\n');
  }
}
