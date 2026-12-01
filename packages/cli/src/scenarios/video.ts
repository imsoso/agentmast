import type { Scenario, ScenarioStep } from '../adapters/replay.js';
import { simulatedRefactorDataset } from './datasets.js';

/**
 * 30-second storyboard (docs/demo-storyboard.md):
 *  0–3s   4 sessions running
 *  3–7s   #2 + #3 hit approvals (git push --force / Edit .env)
 *  7–12s  #2 approved from Telegram
 *  12–16s #3 gets a Reply → agent switches to .env.example
 *  16–26s token race: full context vs trimmed
 *  26–30s all sessions done
 */
const sessions: Scenario['sessions'] = [
  { id: 's1', kind: 'claude-code', title: 'api-refactor', cwd: '~/acme/api' },
  { id: 's2', kind: 'claude-code', title: 'billing-tests', cwd: '~/acme/billing' },
  { id: 's3', kind: 'codex', title: 'web-dashboard', cwd: '~/acme/web' },
  { id: 's4', kind: 'claude-code', title: 'docs-i18n', cwd: '~/acme/docs' },
];

const actions: Record<string, [string, Record<string, unknown>][]> = {
  s1: [
    ['Read', { file_path: 'src/routes/orders.ts' }],
    ['Grep', { pattern: 'legacyAuth(' }],
    ['Edit', { file_path: 'src/routes/orders.ts' }],
    ['Bash', { command: 'pnpm tsc --noEmit' }],
    ['Edit', { file_path: 'src/middleware/auth.ts' }],
    ['Bash', { command: 'pnpm test routes' }],
  ],
  s2: [
    ['Read', { file_path: 'billing/invoice.py' }],
    ['Write', { file_path: 'tests/test_invoice.py' }],
    ['Bash', { command: 'pytest -q tests/test_invoice.py' }],
    ['Edit', { file_path: 'billing/tax.py' }],
    ['Bash', { command: 'pytest -q' }],
  ],
  s3: [
    ['Read', { file_path: 'app/settings/page.tsx' }],
    ['Edit', { file_path: 'app/settings/page.tsx' }],
    ['Bash', { command: 'npm run lint' }],
    ['Read', { file_path: 'lib/config.ts' }],
  ],
  s4: [
    ['Glob', { pattern: 'docs/**/*.md' }],
    ['Write', { file_path: 'docs/zh-CN/getting-started.md' }],
    ['Write', { file_path: 'docs/ja/getting-started.md' }],
    ['Edit', { file_path: 'docs/.vitepress/config.ts' }],
    ['Write', { file_path: 'docs/es/getting-started.md' }],
  ],
};

const steps: ScenarioStep[] = [];
const ev = (at: number, e: Extract<ScenarioStep, { event: unknown }>['event']) => steps.push({ at, event: e });

// 0s: everyone starts and gets a prompt
const prompts: Record<string, string> = {
  s1: 'Replace legacyAuth with the new session middleware',
  s2: 'Raise billing test coverage to 90%',
  s3: 'Add a settings page with feature flags',
  s4: 'Translate getting-started into zh-CN / ja / es',
};
sessions.forEach((s, i) => {
  ev(0.05 * i, { sessionId: s.id, type: 'session_start' });
  ev(0.2 + 0.1 * i, { sessionId: s.id, type: 'prompt', text: prompts[s.id] });
});

// background tool activity: windows where each session is "running"
function activity(id: string, from: number, to: number, every: number, offset = 0) {
  const list = actions[id];
  let k = 0;
  for (let t = from + offset; t < to; t += every, k++) {
    const [name, input] = list[k % list.length];
    ev(t, { sessionId: id, type: 'tool_pre', tool: { name, input } });
    ev(t + 0.3, { sessionId: id, type: 'usage', usage: { input: 3800 + ((k * 977) % 2400), output: 300 + ((k * 131) % 400) } });
  }
}
activity('s1', 0.6, 26, 1.6);
activity('s2', 0.8, 3.4, 0.9);
activity('s2', 10.2, 26, 1.8, 0.3);
activity('s3', 0.7, 4.4, 1.0);
activity('s3', 14.6, 26, 1.7);
activity('s4', 0.9, 26, 1.4, 0.2);

// 3.5s: dangerous command on #2
steps.push({
  at: 3.5,
  approval: {
    id: 'demo-push',
    sessionId: 's2',
    risk: 'high',
    summary: 'Force-push to main',
    detail: { tool: 'Bash', command: 'git push --force origin main' },
    tool: { name: 'Bash', input: { command: 'git push --force origin main' } },
  },
});
// 4.5s: sensitive file on #3
steps.push({
  at: 4.5,
  approval: {
    id: 'demo-env',
    sessionId: 's3',
    risk: 'medium',
    summary: 'Edit secrets file .env',
    detail: { tool: 'Edit', filePath: '.env', diffPreview: '+ FEATURE_FLAGS_KEY=sk_live_…' },
    tool: { name: 'Edit', input: { file_path: '.env' } },
  },
});

// 9.5s: approved from phone
steps.push({ at: 9.5, decide: { approvalId: 'demo-push', action: 'approve' } });
// 13s: reply with guidance instead of approve/reject
const envReply = { approvalId: 'demo-env', text: '别动 .env，改 .env.example' };
steps.push({ at: 12, phoneReply: { ...envReply, duration: 0.8 } });
steps.push({ at: 13, decide: { ...envReply, action: 'reply' } });
ev(14, { sessionId: 's3', type: 'tool_pre', tool: { name: 'Edit', input: { file_path: '.env.example' } } });

// 16s: token race
steps.push({ at: 16, tokenRace: { datasetId: 'sim-refactor', duration: 9.5 } });

// 26–28s: wrap up
sessions.forEach((s, i) => {
  ev(26 + 0.35 * i, { sessionId: s.id, type: 'stop' });
  ev(27 + 0.35 * i, { sessionId: s.id, type: 'session_end' });
});

export const videoScenario: Scenario = {
  id: 'video',
  title: '30s demo: 4 agents, remote approval, token race',
  duration: 30,
  sessions,
  datasets: [simulatedRefactorDataset()],
  timeline: steps,
};

export const scenarios: Record<string, Scenario> = { video: videoScenario };
