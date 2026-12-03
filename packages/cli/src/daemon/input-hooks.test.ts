import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '@agentdeck/shared';
import { normalizeClaudeHook } from '../adapters/claude-hooks.js';
import { normalizeZCodeHook } from '../adapters/zcode-hooks.js';
import { normalizeAntigravityHook } from '../adapters/antigravity-hooks.js';
import { Bus } from './bus.js';

const providers = [
  { name: 'Claude', event: (phase: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', id: string) =>
    normalizeClaudeHook(phase === 'PreToolUse' ? 'pre-tool' : phase === 'PostToolUse' ? 'post-tool' : 'post-tool-failure', {
      hook_event_name: phase, session_id: 'session', tool_use_id: id, tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'private question' }] }, tool_response: 'private answer',
    }, 1) },
  { name: 'ZCode', event: (phase: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', id: string) =>
    normalizeZCodeHook(phase === 'PreToolUse' ? 'pre-tool' : phase === 'PostToolUse' ? 'post-tool' : 'post-tool-failure', {
      hook_event_name: phase, session_id: 'session', tool_use_id: id, tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'private question' }] }, tool_response: 'private answer',
    }, 1) },
  { name: 'Antigravity', event: (phase: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', id: string) =>
    normalizeAntigravityHook(phase === 'PreToolUse' ? 'pre-tool' : 'post-tool', {
      hookEventName: phase === 'PostToolUseFailure' ? 'PostToolUse' : phase, conversationId: 'session',
      toolCall: { id, name: 'ask_question', args: { question: 'private question' } }, toolResponse: 'private answer',
    }, 1) },
];

describe.each(providers)('$name interactive input', ({ event }) => {
  it('tracks calls independently and clears completed or failed questions without retaining content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentmast-input-'));
    vi.stubEnv('AGENTDECK_STATE_DIR', dir);
    try {
      const bus = new Bus({ mode: 'live', persist: true });
      const send = (phase: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure', id: string) => bus.ingest(event(phase, id) as AgentEvent);
      expect(send('PreToolUse', 'private-id-1')).toMatchObject({ status: 'running', pendingInputCount: 1 });
      expect(send('PreToolUse', 'private-id-1').pendingInputCount).toBe(1);
      expect(send('PreToolUse', 'private-id-2').pendingInputCount).toBe(2);
      expect(send('PostToolUse', 'unrelated-id').pendingInputCount).toBe(2);
      expect(send('PostToolUse', 'private-id-1').pendingInputCount).toBe(1);
      expect(send('PostToolUseFailure', 'private-id-2').pendingInputCount).toBeUndefined();
      expect(JSON.stringify(bus.snapshot())).not.toMatch(/private question|private answer|private-id/);
      expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).not.toMatch(/private question|private answer|private-id|inputCallId/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clears a pending interactive call when the turn stops', () => {
    const bus = new Bus({ mode: 'live' });
    const start = event('PreToolUse', 'call')!;
    bus.ingest(start);
    expect(bus.ingest({ sessionId: 'session', kind: start.kind, type: 'stop', ts: 2 })).toMatchObject({ status: 'turn_done' });
    expect(bus.snapshot().sessions[0].pendingInputCount).toBeUndefined();
  });
});
