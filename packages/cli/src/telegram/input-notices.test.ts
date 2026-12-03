import { Bot } from 'grammy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bus } from '../daemon/bus.js';
import { InputRequests } from '../daemon/input-requests.js';
import { installTelegramInputNotices } from './input-notices.js';

function fixture() {
  const bot = new Bot('123456:test_bot_token');
  let next = 10;
  const sent = vi.spyOn(bot.api, 'sendMessage').mockImplementation(async () => ({ message_id: ++next }) as never);
  const edited = vi.spyOn(bot.api, 'editMessageText').mockResolvedValue(true as never);
  const bus = new Bus({ mode: 'live' });
  const report = vi.fn();
  const dispose = installTelegramInputNotices(bot, 41, bus, report);
  return { bot, sent, edited, bus, report, dispose };
}

function update(bus: Bus, count: number, kind: 'codex' | 'claude-code' = 'codex') {
  const base = { sessionId: 'session', kind, ts: Date.now() } as const;
  if (!bus.snapshot().sessions.length) bus.ingest({ ...base, type: 'prompt', cwd: '/private/project', text: 'private prompt' });
  bus.ingest({ ...base, type: 'input_status', pendingInputCount: count });
}

afterEach(() => vi.useRealTimers());

describe('Telegram native input reminders', () => {
  it('notifies once per new question, excludes private content and closes notices after answers', async () => {
    vi.useFakeTimers();
    const { sent, edited, bus, dispose } = fixture();
    try {
      update(bus, 1); update(bus, 1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent).toHaveBeenCalledTimes(1);
      expect(sent.mock.calls[0][1]).toContain('Open this conversation in Codex to answer.');
      expect(sent.mock.calls[0][1]).not.toMatch(/private prompt|\/private/);
      update(bus, 2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent).toHaveBeenCalledTimes(2);
      update(bus, 1); update(bus, 0);
      await vi.advanceTimersByTimeAsync(0);
      expect(edited).toHaveBeenCalledTimes(2);
    } finally { dispose(); }
  });

  it('does not send a duplicate reminder while a remotely answerable question is active', async () => {
    vi.useFakeTimers();
    const { sent, bus, dispose } = fixture();
    const inputs = new InputRequests(bus);
    try {
      update(bus, 1, 'claude-code');
      const { request } = inputs.create('session', [{ question: 'Secret?', header: 'Example', options: [], multiSelect: false }], 10000);
      await vi.advanceTimersByTimeAsync(1500);
      expect(sent).not.toHaveBeenCalled();
      inputs.resolve(request.id, ['answer']);
      await vi.advanceTimersByTimeAsync(2500);
      update(bus, 0, 'claude-code');
      await vi.advanceTimersByTimeAsync(2500);
      expect(sent).not.toHaveBeenCalled();
    } finally { inputs.close(); dispose(); }
  });

  it('handles a remote question arriving before the input status', async () => {
    vi.useFakeTimers();
    const { sent, bus, dispose } = fixture();
    const inputs = new InputRequests(bus);
    try {
      inputs.create('session', [{ question: 'Private?', header: 'Example', options: [], multiSelect: false }], 10000);
      update(bus, 1, 'claude-code');
      await vi.advanceTimersByTimeAsync(1500);
      expect(sent).not.toHaveBeenCalled();
    } finally { inputs.close(); dispose(); }
  });

  it('recognizes a remotely answerable question already present when the bot starts', async () => {
    vi.useFakeTimers();
    const bot = new Bot('123456:test_bot_token');
    const sent = vi.spyOn(bot.api, 'sendMessage').mockResolvedValue({ message_id: 1 } as never);
    const bus = new Bus({ mode: 'live' });
    update(bus, 1, 'claude-code');
    const inputs = new InputRequests(bus);
    inputs.create('session', [{ question: 'Private?', header: 'Example', options: [], multiSelect: false }], 10000);
    const dispose = installTelegramInputNotices(bot, 41, bus, vi.fn(), inputs);
    try {
      await vi.advanceTimersByTimeAsync(1500);
      expect(sent).not.toHaveBeenCalled();
    } finally { inputs.close(); dispose(); }
  });

  it('sends a native reminder when a remote question falls back', async () => {
    vi.useFakeTimers();
    const { sent, bus, dispose } = fixture();
    const inputs = new InputRequests(bus);
    try {
      update(bus, 1, 'claude-code');
      const { request } = inputs.create('session', [{ question: 'Secret?', header: 'Example', options: [], multiSelect: false }], 10000);
      inputs.resolve(request.id);
      await vi.advanceTimersByTimeAsync(2000);
      expect(sent).toHaveBeenCalledTimes(1);
      expect(sent.mock.calls[0][1]).toContain('Open this conversation in Claude Code');
    } finally { inputs.close(); dispose(); }
  });

  it('does not notify an already idle session', async () => {
    vi.useFakeTimers();
    const { sent, bus, dispose } = fixture();
    try {
      const ts = Date.now() - 600_001;
      bus.ingest({ sessionId: 'old', kind: 'codex', type: 'prompt', ts });
      bus.ingest({ sessionId: 'old', kind: 'codex', type: 'input_status', pendingInputCount: 1, ts: Date.now() });
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent).not.toHaveBeenCalled();
    } finally { dispose(); }
  });

  it('retries a temporary delivery failure and does not send stale or already answered questions', async () => {
    vi.useFakeTimers();
    const { sent, bus, report, dispose } = fixture();
    sent.mockRejectedValueOnce(new Error('offline'));
    try {
      update(bus, 1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(report).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent).toHaveBeenCalledTimes(2);
      update(bus, 0);
      update(bus, 1);
      update(bus, 0);
      await vi.advanceTimersByTimeAsync(1000);
      expect(sent).toHaveBeenCalledTimes(2);
    } finally { dispose(); }
  });
});
