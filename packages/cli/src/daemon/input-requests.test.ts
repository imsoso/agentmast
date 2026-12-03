import { describe, expect, it, vi } from 'vitest';
import { Bus } from './bus.js';
import { InputRequests, parseQuestions } from './input-requests.js';

const sample = [{ question: 'Choose?', header: 'Choice', options: [{ label: 'Yes', description: 'Proceed' }], multiSelect: false }];

describe('input requests', () => {
  it('validates shapes and rejects ambiguous or oversized questions', () => {
    expect(parseQuestions(sample)).toEqual(sample);
    expect(parseQuestions([...sample, ...sample])).toBeUndefined();
    expect(parseQuestions([{ ...sample[0], options: [sample[0].options[0], sample[0].options[0]] }])).toBeUndefined();
    expect(parseQuestions([{ ...sample[0], isSecret: true }])).toBeUndefined();
    expect(parseQuestions([{ ...sample[0], question: 'x'.repeat(2001) }])).toBeUndefined();
    expect(parseQuestions([{ ...sample[0], options: [{ label: 'ok' }] }])).toBeUndefined();
  });

  it('accepts exactly one complete answer set and publishes only lifecycle events', async () => {
    const bus = new Bus({ mode: 'live' });
    const publish = vi.fn(); bus.subscribe(publish);
    const broker = new InputRequests(bus);
    const { request, result } = broker.create('session', sample, 10000);
    expect(broker.resolve(request.id, [])).toBe(false);
    expect(broker.resolve(request.id, [''])).toBe(false);
    expect(broker.resolve(request.id, ['yes'])).toBe(true);
    expect(broker.resolve(request.id, ['later'])).toBe(false);
    await expect(result).resolves.toEqual(['yes']);
    expect(broker.list()).toEqual([]);
    expect(publish.mock.calls.at(-1)?.[0]).toEqual({ type: 'input_resolved', id: request.id, outcome: 'answered' });
    expect(JSON.stringify(publish.mock.calls)).not.toContain('later');
  });

  it('rejects a late answer even if the timeout callback has not run', async () => {
    vi.useFakeTimers();
    try {
      const broker = new InputRequests(new Bus({ mode: 'live' }));
      const { request, result } = broker.create('s', sample, 50);
      vi.setSystemTime(Date.now() + 51);
      expect(broker.resolve(request.id, ['late'])).toBe(false);
      await expect(result).resolves.toBeUndefined();
    } finally { vi.useRealTimers(); }
  });

  it('falls back on timeout or disconnect', async () => {
    vi.useFakeTimers();
    try {
      const broker = new InputRequests(new Bus({ mode: 'live' }));
      const first = broker.create('s', sample, 50);
      await vi.advanceTimersByTimeAsync(50);
      await expect(first.result).resolves.toBeUndefined();
      const second = broker.create('s', sample, 100);
      broker.close();
      await expect(second.result).resolves.toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
});
