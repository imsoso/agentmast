import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useId, useState } from 'react';
import type { Session, TokenDataset, TokenSample, TokenUsage } from '@agentdeck/shared';
import { fmtTokens, KIND_LABEL, reportedTokenTotal, tokenUsageByAgent } from '../format';
import { AgentIcon, Icon } from './Icon';

function valueAt(samples: TokenSample[], t: number): number {
  if (samples.length === 0) return 0;
  if (t <= samples[0].t) return samples[0].cumulative;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (t <= b.t) return a.cumulative + ((b.cumulative - a.cumulative) * (t - a.t)) / (b.t - a.t || 1);
  }
  return samples[samples.length - 1].cumulative;
}

const COLORS = [
  'from-rose-500 to-orange-400',
  'from-emerald-500 to-teal-300',
  'from-sky-500 to-indigo-400',
];

const TOKEN_FIELDS = [
  ['input', 'Input'],
  ['output', 'Output'],
  ['cacheRead', 'Cache read'],
  ['cacheCreation', 'Cache creation'],
] as const satisfies readonly [keyof TokenUsage, string][];

const usd = (value: number) => `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;

function TokenBreakdown({ tokens }: { tokens?: Partial<TokenUsage> }) {
  return (
    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 min-[480px]:grid-cols-4">
      {TOKEN_FIELDS.map(([field, label]) => (
        <div key={field}>
          <dt className="text-[11px] text-zinc-400">{label}</dt>
          <dd className="tabular mt-0.5 font-mono text-xs text-zinc-200">{tokens?.[field]?.toLocaleString('en-US') ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

function LiveTokenUsage({ sessions }: { sessions: readonly Session[] }) {
  const [view, setView] = useState<'By session' | 'By agent'>('By session');
  const byAgent = view === 'By agent';
  const rows = byAgent ? tokenUsageByAgent(sessions).map(group => ({
    ...group, id: group.kind, title: KIND_LABEL[group.kind],
    description: group.sessionCount === 1 ? '1 session' : `${group.sessionCount} sessions`,
  })) : sessions.flatMap(session => {
    const total = reportedTokenTotal(session.tokens);
    return total === undefined ? [] : [{ ...session, total, description: session.title, title: KIND_LABEL[session.kind] }];
  }).sort((a, b) => b.lastEventAt - a.lastEventAt);

  if (!rows.length) {
    return <div className="mt-4 rounded-xl border border-dashed border-zinc-700 bg-zinc-950/35 p-5 text-sm font-medium text-zinc-200">Waiting for session usage</div>;
  }

  const maximum = rows.reduce((max, row) => Math.max(max, row.total), 1);
  return (
    <div className="mt-4">
      <div role="group" aria-label="Group token totals" className="inline-flex gap-1 rounded-lg border border-zinc-800 bg-zinc-950/60 p-1">
        {(['By session', 'By agent'] as const).map(option => (
          <button key={option} type="button" aria-pressed={view === option} onClick={() => setView(option)}
            className="cursor-pointer rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-emerald-400 aria-pressed:bg-zinc-800 aria-pressed:text-zinc-100">
            {option}
          </button>
        ))}
      </div>
      <ul aria-label={byAgent ? 'Agent token totals' : 'Session token totals'} className="mt-2 max-h-80 divide-y divide-zinc-800/80 overflow-y-auto">
        {rows.map(({ id, kind, title, description, tokens, total }) => (
          <li key={`${view}:${id}`}>
            <details className="group px-0.5 py-3">
              <summary className="cursor-pointer list-none rounded-sm focus-visible:outline-2 focus-visible:outline-emerald-400 [&::-webkit-details-marker]:hidden">
                <span className="flex items-center justify-between gap-3">
                  <span className="inline-flex min-w-0 items-center gap-2 text-sm font-medium text-zinc-200">
                    <AgentIcon kind={kind} />
                    <span className="shrink-0 leading-none">{title}</span>
                    <span className="min-w-0 truncate text-xs text-zinc-400" title={description}>{description}</span>
                  </span>
                  <span className="tabular inline-flex shrink-0 items-center gap-2 font-mono text-sm text-zinc-200">
                    {fmtTokens(total)} <Icon name="chevron" className="size-3.5 text-zinc-400 group-open:rotate-180" />
                  </span>
                </span>
                <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-zinc-800" aria-hidden="true">
                  <span className="block h-full rounded-full bg-emerald-400/75 motion-safe:transition-[width]" style={{ width: `${total / maximum * 100}%` }} />
                </span>
              </summary>
              <TokenBreakdown tokens={tokens} />
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function TokenRace({ dataset, t, liveSessions }: { dataset?: TokenDataset; t?: number; liveSessions?: readonly Session[] }) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const reduceMotion = useReducedMotion();
  const cost = dataset?.metric === 'cost_usd';
  const format = (value: number) => cost ? usd(value) : fmtTokens(value);
  const end = Math.max(0, ...(dataset?.variants.map(variant => variant.samples.at(-1)?.t ?? 0) ?? []));
  const elapsed = t ?? end;
  const finished = elapsed >= end - 1e-6;
  const baseline = dataset?.variants[0]?.samples.at(-1)?.cumulative ?? 0;
  const comparison = dataset?.variants.at(-1);
  const finalValue = comparison?.samples.at(-1)?.cumulative;
  const savings = baseline > 0 && finalValue !== undefined ? 1 - finalValue / baseline : 0;

  return (
    <section aria-labelledby="race-title" className="panel rounded-2xl p-4 sm:p-5 xl:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <h2 id="race-title" className="section-title">Token Race</h2>
        {dataset ? (
          <span className={`rounded-md border px-2 py-1 font-mono text-[11px] font-medium ${dataset.measured ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300' : 'border-zinc-700 bg-zinc-800/70 text-zinc-300'}`}
            title={dataset.measured ? 'Recorded from benchmark runs' : 'Illustrative replay data'}>
            {dataset.measured ? 'measured' : 'simulated'} · {cost ? 'cost' : 'tokens'}
          </span>
        ) : liveSessions && (
          <span className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 font-mono text-[11px] font-medium text-emerald-300">live · tokens</span>
        )}
      </div>
      {!dataset?.variants.length ? liveSessions ? <LiveTokenUsage sessions={liveSessions} /> : (
        <div className="mt-4 rounded-xl border border-dashed border-zinc-700 bg-zinc-950/35 p-5">
          <p className="text-sm font-medium text-zinc-200">No benchmark data</p>
        </div>
      ) : (
        <>
          <div className="mt-3">
            <h3 className="text-base font-semibold leading-snug text-zinc-100">{dataset.task}</h3>
            <p className="mt-1 font-mono text-xs text-zinc-400">{dataset.model} <span aria-hidden="true">·</span> {cost ? 'USD' : 'Context tokens'}</p>
          </div>

          <div className="mt-4 space-y-3.5">
            {dataset.variants.map((variant, index) => {
              const value = valueAt(variant.samples, elapsed);
              const ratio = dataset.limitBudget > 0 ? value / dataset.limitBudget : 0;
              const hot = ratio >= 0.8;
              const shake = hot && !finished && !reduceMotion;
              return (
                <div key={variant.id}>
                  <div className="mb-1.5 flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-zinc-200">{variant.label}</span>
                    <span className={`tabular shrink-0 font-mono text-xl font-semibold leading-none ${hot ? 'text-rose-300' : 'text-zinc-100'}`}>{format(value)}</span>
                  </div>
                  <motion.div
                    animate={shake ? { x: [0, -2, 2, 0] } : { x: 0 }}
                    transition={{ repeat: shake ? Infinity : 0, duration: 0.25 }}
                    className="relative h-2.5 overflow-hidden rounded-full bg-zinc-800"
                    aria-hidden="true"
                  >
                    <div className={`h-full rounded-full bg-gradient-to-r ${COLORS[index % COLORS.length]} transition-[width] duration-100 ease-linear`}
                      style={{ width: `${Math.max(0, Math.min(1, ratio)) * 100}%` }} />
                    <div className="absolute inset-y-0 left-[80%] w-px bg-rose-300/65" />
                  </motion.div>
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-[11px] text-zinc-400">
                    <span className="tabular font-mono">{Math.round(ratio * 100)}% of illustrative budget</span>
                    {hot && <span className="inline-flex items-center gap-1 text-rose-300"><Icon name="warning" className="size-3" /> {ratio > 1 ? 'Over budget' : 'Near budget'}</span>}
                  </div>
                </div>
              );
            })}
          </div>

          <div className={`relative mt-4 flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border px-3.5 py-2 transition-colors ${finished && savings > 0 ? 'border-emerald-400/20 bg-emerald-400/[.06]' : 'border-zinc-800/90 bg-zinc-950/35'}`}>
            <AnimatePresence mode="popLayout" initial={false}>
              {finished && savings > 0 && dataset.variants.length > 1 ? (
                <motion.p key="saving" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}
                  className="flex flex-wrap items-baseline gap-x-2 text-xs text-emerald-200">
                  <strong className="tabular font-mono text-3xl leading-none font-semibold tracking-tight text-emerald-300">−{Math.round(savings * 100)}%</strong>
                  <span>{dataset.variants.length > 2 && `${comparison?.label} · `}{cost ? 'cost vs baseline' : 'context tokens vs baseline'}</span>
                </motion.p>
              ) : (
                <motion.p key="budget" exit={{ opacity: 0 }} className="text-xs text-zinc-400">
                  Illustrative budget <span className="tabular font-mono text-zinc-200">{format(dataset.limitBudget)}</span>
                </motion.p>
              )}
            </AnimatePresence>
            <button type="button" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(value => !value)}
              className="deck-button ml-auto shrink-0">
              Token breakdown <Icon name="chevron" className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            </button>
          </div>

          <div id={detailsId} hidden={!expanded} className="mt-3 space-y-2.5">
            <p className="text-xs text-zinc-400">Token totals for completed runs</p>
            {dataset.variants.map(variant => (
              <div key={variant.id} className="rounded-xl border border-zinc-800 bg-zinc-950/35 p-3">
                <h4 className="text-xs font-semibold text-zinc-200">{variant.label}</h4>
                <TokenBreakdown tokens={variant.totals} />
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
