import { readFile } from 'node:fs/promises';
import { TOKEN_FIELDS, type TokenDataset } from '@agentdeck/shared';

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function label(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isDataset(data: unknown): data is TokenDataset {
  if (!record(data) || !label(data.id) || !label(data.task) || !label(data.model)
    || (data.metric !== 'cost_usd' && data.metric !== 'context_tokens')
    || typeof data.measured !== 'boolean' || !nonnegative(data.limitBudget)
    || !Array.isArray(data.variants) || data.variants.length < 2) return false;

  const ids = new Set<string>();
  for (const variant of data.variants) {
    if (!record(variant) || !label(variant.id) || ids.has(variant.id) || !label(variant.label)
      || !record(variant.totals) || !Array.isArray(variant.samples) || !variant.samples.length) return false;
    ids.add(variant.id);
    const { totals } = variant;
    if (!TOKEN_FIELDS.every(field => nonnegative(totals[field]) && Number.isSafeInteger(totals[field]))
      || (totals.costUsd !== undefined && !nonnegative(totals.costUsd))) return false;
    let previousTime = -1;
    let previousValue = 0;
    for (const sample of variant.samples) {
      if (!record(sample) || !nonnegative(sample.t) || sample.t <= previousTime
        || !nonnegative(sample.cumulative) || sample.cumulative < previousValue) return false;
      previousTime = sample.t;
      previousValue = sample.cumulative;
    }
  }
  return true;
}

export async function loadBenchmark(path: string): Promise<TokenDataset> {
  const data: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!isDataset(data)) throw new Error(`Invalid benchmark dataset in ${path}. Expected the TokenDataset format with at least two runs.`);
  return data;
}
