import { appendFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { reduceSession, type AgentEvent, type Session } from '@agentdeck/shared';
import { TRANSCRIPT_IDLE_MS, TranscriptUsage } from './transcripts.js';
import { createUsageReader } from './usage.js';

const assistant = (id: string, output: number, requestId = 'request-a') => JSON.stringify({
  type: 'assistant', requestId, message: { id, usage: {
    input_tokens: 12, output_tokens: output, cache_read_input_tokens: 3, cache_creation_input_tokens: 2,
  } },
});

const codexItem = (item: object) => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } });
const codexQuestions = (id: string, ...titles: string[]) => codexItem({
  type: 'AgentMessage', id, delivery: 'async', questions: titles.map(title => ({ title })),
});
const codexAnswer = (id: string, index: number) =>
  `<send_user_message_question_reply>\n${JSON.stringify([{
    questionItemId: JSON.stringify(['request_user_input_async', id, index]), answer: 'Yes',
  }])}\n</send_user_message_question_reply>`;
const codexPrompt = (text: string) => codexItem({
  type: 'UserMessage', client_id: 'composer-message', content: [{ type: 'text', text }],
});

describe('Codex async input tracking', () => {
  it('counts published questions and matches individual answers without treating tool acceptance or injected text as input', () => {
    const reader = createUsageReader('codex');
    reader.consume(JSON.stringify({ type: 'response_item', payload: {
      type: 'function_call_output', output: '{"accepted":true}',
    } }));
    reader.consume(codexItem({ type: 'AgentMessage', delivery: 'async', id: 'note', content: ['Progress update'] }));
    expect(reader.pendingInputCount()).toBe(0);

    const question = codexQuestions('call-a', 'Proceed?', 'Which option?');
    reader.consume(question);
    reader.consume(question);
    reader.consume(codexPrompt(codexAnswer('different-call', 0)));
    reader.consume(JSON.stringify({ type: 'response_item', payload: {
      type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…</environment_context>' }],
    } }));
    expect(reader.pendingInputCount()).toBe(2);
    reader.consume(codexPrompt(codexAnswer('call-a', 1)));
    expect(reader.pendingInputCount()).toBe(1);
    reader.consume(codexPrompt('Continue with a different task.'));
    expect(reader.pendingInputCount()).toBe(0);
  });

  it('keeps the question visible through turn completion and clears it after a late transcript answer', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'agentmast-codex-input-'));
    const path = join(temp, 'transcript.jsonl');
    let session: Session | undefined;
    const ingest = (event: AgentEvent) => { session = reduceSession(session, event); };
    const collector = new TranscriptUsage(ingest);
    const hook = (type: AgentEvent['type'], ts: number) => {
      const event = { sessionId: 'session', kind: 'codex' as const, type, ts };
      ingest(event);
      collector.track(event, path);
    };
    try {
      await writeFile(path, codexQuestions('call-a', 'Proceed?') + '\n');
      hook('prompt', 1);
      await expect.poll(() => session).toMatchObject({ status: 'running', lastEventAt: 1, pendingInputCount: 1 });
      hook('stop', 2);
      expect(session).toMatchObject({ status: 'turn_done', lastEventAt: 2, pendingInputCount: 1 });

      await appendFile(path, codexPrompt(codexAnswer('call-a', 0)) + '\n');
      await expect.poll(() => session?.pendingInputCount, { timeout: 2000 }).toBeUndefined();
      expect(session).toMatchObject({ status: 'turn_done', lastEventAt: 2, pendingApprovalIds: [] });
    } finally {
      collector.close();
      await rm(temp, { recursive: true, force: true });
    }
  });
});

describe('transcript token usage', () => {
  it('keeps interrupted Codex turns without token reports unavailable and reads a later report', () => {
    const reader = createUsageReader('codex');
    reader.consume(JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }));
    reader.consume(JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } }));
    expect(reader.totals()).toEqual({});
    reader.consume(JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: {
      input_tokens: 30, cached_input_tokens: 20, output_tokens: 5,
    } } } }));
    expect(reader.totals()).toEqual({ input: 10, cacheRead: 20, output: 5 });
  });

  it('keeps the last Claude usage for each message and request pair', () => {
    const reader = createUsageReader('claude-code');
    reader.consume(JSON.stringify({ type: 'assistant', message: { id: 'placeholder', model: '<synthetic>', usage: { input_tokens: 0 } } }));
    expect(reader.totals()).toEqual({});
    for (const line of ['not JSON', assistant('a', 1), assistant('a', 6), assistant('a', 4, 'request-b')]) reader.consume(line);
    reader.consume(JSON.stringify({ ...JSON.parse(assistant('b', 30)), isSidechain: true }));
    expect(reader.totals()).toEqual({ input: 24, output: 10, cacheRead: 6, cacheCreation: 4 });
  });

  it('uses the latest Codex cumulative snapshot without double-counting cache or reasoning', () => {
    const reader = createUsageReader('codex');
    const event = (usage: object) => JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage } } });
    reader.consume(event({ input_tokens: 15, output_tokens: 2, cached_input_tokens: 0 }));
    expect(reader.totals()).toEqual({ input: 15, output: 2, cacheRead: 0 });
    const latest = event({ input_tokens: 45, cached_input_tokens: 18, cache_write_input_tokens: 7, output_tokens: 12, reasoning_output_tokens: 5 });
    reader.consume(latest);
    reader.consume(latest);
    reader.consume(JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: null } }));
    expect(reader.totals()).toEqual({ input: 20, output: 12, cacheRead: 18, cacheCreation: 7 });
  });

  it('counts completed Antigravity model steps once and keeps unreported cache writes unknown', () => {
    const reader = createUsageReader('antigravity');
    const step = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', input_tokens: 12, output_tokens: 4, cache_read_tokens: 30 };
    for (const row of [{ ...step, step_index: 1 }, { ...step, step_index: 1 }, { ...step, step_index: 2, output_tokens: 6 },
      { ...step, step_index: 3, status: 'ERROR' }, { ...step, step_index: 4, source: 'USER' }]) reader.consume(JSON.stringify(row));
    expect(reader.totals()).toEqual({ input: 24, output: 10, cacheRead: 60 });
  });

  it('reads final Codex and Antigravity replies without using commentary, tool output, or user text', () => {
    const codex = createUsageReader('codex');
    const message = { type: 'message', role: 'assistant', status: 'completed', phase: 'final_answer' };
    const response = (fields: object, text: string) => JSON.stringify({ type: 'response_item', payload: {
      ...message, ...fields, content: [{ type: 'output_text', text }],
    } });
    codex.consume(response({}, 'Completed the change.\nTests passed.'));
    codex.consume(response({ phase: 'commentary' }, 'Commentary'));
    codex.consume(response({ role: 'user' }, 'User text'));
    expect(codex.lastReply()).toBe('Completed the change. Tests passed.');

    const agv = createUsageReader('antigravity');
    const step = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 1 };
    agv.consume(JSON.stringify({ ...step, content: 'Finished the change.' }));
    agv.consume(JSON.stringify({ ...step, step_index: 2, content: 'Tool preamble', tool_calls: [{}] }));
    expect(agv.lastReply()).toBe('Finished the change.');
  });

  it('reads late appends and replaces totals after file rotation', async () => {
    const temp = await mkdtemp(join(tmpdir(), 'agentdeck-usage-'));
    const path = join(temp, 'transcript.jsonl');
    const updates: AgentEvent[] = [];
    const collector = new TranscriptUsage(event => updates.push(event));
    const hook = (type: AgentEvent['type']) => collector.track({ sessionId: 'session', kind: 'claude-code', ts: 1, type }, path);
    try {
      const row = assistant('a', 1);
      await writeFile(path, row.slice(0, -1));
      hook('session_start');
      await appendFile(path, row.slice(-1) + '\n');
      await expect.poll(() => updates.at(-1)?.usage?.output, { timeout: 2000 }).toBe(1);
      hook('session_end');
      await appendFile(path, assistant('a', 7) + '\n');
      await expect.poll(() => updates.at(-1)?.usage?.output, { timeout: 2000 }).toBe(7);
      await rename(path, join(temp, 'previous.jsonl'));
      await writeFile(path, assistant('b', 4) + '\n');
      hook('session_start');
      await expect.poll(() => updates.at(-1)?.usage, { timeout: 2000 }).toEqual({ input: 12, output: 4, cacheRead: 3, cacheCreation: 2 });
      // The same inode can be truncated and grow past the last offset before a poll.
      await writeFile(path, assistant('c', 11) + '\n' + assistant('d', 16) + '\n');
      hook('stop');
      await expect.poll(() => updates.at(-1)?.usage, { timeout: 2000 }).toEqual({ input: 24, output: 27, cacheRead: 6, cacheCreation: 4 });
      expect(updates.every(update => update.usageMode === 'total')).toBe(true);
    } finally {
      collector.close();
      await rm(temp, { recursive: true, force: true });
    }
  });

  it('stops polling idle sessions and rebuilds totals on the next hook', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const temp = await mkdtemp(join(tmpdir(), 'agentdeck-usage-idle-'));
    const path = join(temp, 'transcript.jsonl');
    const updates: AgentEvent[] = [];
    const collector = new TranscriptUsage(event => updates.push(event));
    const track = () => collector.track({ sessionId: 'session', kind: 'claude-code', type: 'prompt', ts: Date.now() }, path);
    try {
      await writeFile(path, assistant('a', 1) + '\n');
      track();
      await expect.poll(() => updates.at(-1)?.usage?.output).toBe(1);
      vi.setSystemTime(Date.now() + TRANSCRIPT_IDLE_MS);
      vi.advanceTimersByTime(1000);
      expect(vi.getTimerCount()).toBe(0);
      await appendFile(path, assistant('b', 4) + '\n');
      track();
      await expect.poll(() => updates.at(-1)?.usage?.output).toBe(5);
    } finally {
      collector.close();
      vi.useRealTimers();
      await rm(temp, { recursive: true, force: true });
    }
  });
});
