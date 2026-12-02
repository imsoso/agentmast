import type { SessionStatus } from '@agentdeck/shared';

export const fmtTokens = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));

export const fmtElapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
};

export const STATUS: Record<SessionStatus, { label: string; dot: string; text: string; border: string; glow: string }> = {
  running: { label: 'Running', dot: 'bg-emerald-400', text: 'text-emerald-300', border: 'border-emerald-500/30', glow: 'shadow-emerald-500/10' },
  waiting_approval: { label: 'Waiting Approval', dot: 'bg-amber-400', text: 'text-amber-300', border: 'border-amber-400/70', glow: 'shadow-amber-500/25' },
  waiting_input: { label: 'Waiting Input', dot: 'bg-sky-400', text: 'text-sky-300', border: 'border-sky-500/40', glow: 'shadow-sky-500/10' },
  idle: { label: 'Idle', dot: 'bg-zinc-500', text: 'text-zinc-400', border: 'border-zinc-700', glow: 'shadow-black/0' },
  done: { label: 'Done', dot: 'bg-violet-400', text: 'text-violet-300', border: 'border-violet-500/30', glow: 'shadow-violet-500/10' },
  waiting_terminal: { label: 'Waiting Terminal', dot: 'bg-orange-400', text: 'text-orange-300', border: 'border-orange-500/40', glow: 'shadow-orange-500/10' },
};

export const RISK_STYLE = {
  unrated: 'bg-zinc-700 text-zinc-200',
  low: 'bg-zinc-700 text-zinc-200',
  medium: 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40',
  high: 'bg-red-500/20 text-red-300 ring-1 ring-red-500/50',
} as const;

export const KIND_LABEL = { 'claude-code': 'Claude Code', codex: 'Codex', zcode: 'ZCode', antigravity: 'Antigravity', generic: 'CLI' } as const;
