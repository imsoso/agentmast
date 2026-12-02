import { TOKEN_FIELDS, type TokenUsage } from '@agentdeck/shared';

export type TranscriptKind = 'claude-code' | 'codex';

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function tokenCount(input: unknown, output: unknown, cacheRead: unknown, cacheCreation: unknown): Partial<TokenUsage> {
  const values = [input, output, cacheRead, cacheCreation];
  const usage: Partial<TokenUsage> = {};
  TOKEN_FIELDS.forEach((field, i) => {
    const value = count(values[i]);
    if (value !== undefined) usage[field] = value;
  });
  return usage;
}

export function createUsageReader(kind: TranscriptKind) {
  const messages = new Map<string, Partial<TokenUsage>>();
  const totals: Partial<TokenUsage> = {};
  const contributors = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  let codexUsage: Partial<TokenUsage> = {};

  return {
    consume(line: string) {
      let row: Record<string, unknown> | undefined;
      try {
        row = object(JSON.parse(line));
      } catch {
        return;
      }
      if (kind === 'codex') {
        if (row?.type !== 'event_msg') return;
        const event = object(row.payload);
        if (event?.type !== 'token_count') return;
        const native = object(object(event.info)?.total_token_usage);
        if (!native) return;
        const reportedInput = count(native.input_tokens);
        const cacheRead = count(native.cached_input_tokens);
        const cacheWrite = count(native.cache_write_input_tokens);
        // Codex includes both cache categories in input and reasoning in output.
        const input = reportedInput === undefined ? undefined : reportedInput - (cacheRead ?? 0) - (cacheWrite ?? 0);
        if (input !== undefined && input < 0) return;
        const next = tokenCount(input, native.output_tokens, cacheRead, cacheWrite);
        if (Object.keys(next).length) codexUsage = next;
        return;
      }
      if (row?.type !== 'assistant' || row.isSidechain === true) return;
      const message = object(row.message);
      const native = object(message?.usage);
      if (!native || typeof message?.id !== 'string' || !message.id || message.model === '<synthetic>') return;
      const next = tokenCount(native.input_tokens, native.output_tokens, native.cache_read_input_tokens, native.cache_creation_input_tokens);
      if (!Object.keys(next).length) return;
      const key = JSON.stringify([message.id, typeof row.requestId === 'string' ? row.requestId : null]);
      const previous = messages.get(key);
      messages.set(key, next);
      for (const field of TOKEN_FIELDS) {
        const before = previous?.[field];
        const after = next[field];
        contributors[field] += Number(after !== undefined) - Number(before !== undefined);
        if (contributors[field]) totals[field] = (totals[field] ?? 0) + (after ?? 0) - (before ?? 0);
        else delete totals[field];
      }
    },
    totals(): Partial<TokenUsage> {
      return kind === 'codex' ? { ...codexUsage } : { ...totals };
    },
  };
}
