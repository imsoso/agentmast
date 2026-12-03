import { basename } from 'node:path';
import type { AgentEvent } from '@agentdeck/shared';

export const ANTIGRAVITY_HOOKS = {
  SessionStart: { argument: 'session-start', type: 'session_start' },
  PreInvocation: { argument: 'pre-invocation', type: 'prompt' },
  PreToolUse: { argument: 'pre-tool', type: 'tool_pre' },
  PostToolUse: { argument: 'post-tool', type: 'tool_post' },
  Stop: { argument: 'stop', type: 'stop' },
} as const satisfies Record<string, { argument: string; type: AgentEvent['type'] }>;

export function normalizeAntigravityHook(argument: string, payload: unknown, ts = Date.now()): AgentEvent | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
  const { hookEventName, conversationId, cwd, workspacePaths, invocationNum, toolCall, fullyIdle } = payload as Record<string, unknown>;
  if (typeof hookEventName !== 'string' || !Object.hasOwn(ANTIGRAVITY_HOOKS, hookEventName)
    || typeof conversationId !== 'string' || !conversationId) return;
  const handler = ANTIGRAVITY_HOOKS[hookEventName as keyof typeof ANTIGRAVITY_HOOKS];
  if (handler.argument !== argument) return;
  if (handler.type === 'stop' && fullyIdle === false) return;

  const workspace = typeof cwd === 'string' && cwd ? cwd : Array.isArray(workspacePaths) ? workspacePaths[0] : undefined;
  const event: AgentEvent = { sessionId: conversationId, kind: 'antigravity', type: handler.type, ts };
  if (typeof workspace === 'string' && workspace) {
    event.cwd = workspace;
    event.title = basename(workspace) || workspace;
  }
  if (event.type === 'prompt' && (invocationNum === 0 || invocationNum === undefined)) event.text = 'Awaiting Antigravity response';

  if (toolCall && typeof toolCall === 'object') {
    const { name, args, id } = toolCall as Record<string, unknown>;
    if ((event.type === 'tool_pre' || event.type === 'tool_post') && name === 'ask_question') {
      event.inputCallId = typeof id === 'string' && id ? id : 'question';
    }
    if (typeof name === 'string' && name) {
      const input = args && typeof args === 'object' ? args as Record<string, unknown> : {};
      const preview = name === 'run_command' ? { command: input.CommandLine }
        : { file_path: input.Path ?? input.Target ?? input.TargetFile ?? input.AbsolutePath ?? input.FilePath ?? input.DirectoryPath ?? input.path, pattern: input.Query };
      event.tool = { name, input: Object.fromEntries(
        Object.entries(preview).flatMap(([key, value]) => typeof value === 'string' ? [[key, value.slice(0, 512)]] : []),
      ) };
    }
  }
  return event;
}

export function antigravityHookOutput(argument: string) {
  // The documented allow decision delegates to Antigravity's own permission policy.
  return argument === 'pre-tool' ? { decision: 'allow' } : {};
}
