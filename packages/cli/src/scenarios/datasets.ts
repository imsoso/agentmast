import type { TokenDataset, TokenUsage, TokenVariant } from '@agentdeck/shared';

// Illustrative USD rates per million tokens. This replay is not benchmark data.
const RATES = { input: 3, output: 15, cacheRead: 0.3, cacheCreation: 3.75 };

function simulatedVariant(id: string, label: string, usageAt: (turn: number) => TokenUsage): TokenVariant {
  const totals: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  const samples = [{ t: 0, cumulative: 0 }];
  let costUsd = 0;
  for (let turn = 0; turn < 24; turn++) {
    const jitter = 1 + 0.12 * Math.sin(turn * 1.7);
    const usage = usageAt(turn);
    for (const field of Object.keys(RATES) as (keyof TokenUsage)[]) {
      const count = Math.round(usage[field] * jitter);
      totals[field] += count;
      costUsd += count * RATES[field] / 1_000_000;
    }
    samples.push({ t: (turn + 1) * 25, cumulative: costUsd });
  }
  return { id, label, samples, totals: { ...totals, costUsd } };
}

export function simulatedRefactorDataset(): TokenDataset {
  const baseline = simulatedVariant('baseline', 'Full context', turn => ({
    input: 14_000 + 3_500 * turn,
    output: 720,
    cacheRead: 12_000 + 3_400 * turn,
    cacheCreation: 4_300,
  }));
  const trimmed = simulatedVariant('trimmed', 'Trimmed', turn => ({
    input: 3_100 + 130 * turn,
    output: 680,
    cacheRead: 4_800 + 360 * turn,
    cacheCreation: 1_400,
  }));
  return {
    id: 'sim-refactor',
    task: 'Refactor billing module + add tests',
    model: 'Claude Sonnet',
    metric: 'cost_usd',
    limitBudget: Math.ceil(baseline.totals.costUsd! / 0.88 * 100) / 100,
    measured: false,
    variants: [baseline, trimmed],
  };
}
