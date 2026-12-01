import type { AgentEvent, AgentKind, ApprovalRequest, Decision, TokenDataset } from '@agentdeck/shared';
import type { Bus } from '../daemon/bus.js';

export type ScenarioStep = { at: number } & (
  | { event: Omit<AgentEvent, 'ts' | 'kind'> & { kind?: AgentKind } }
  | {
      approval: Omit<ApprovalRequest, 'createdAt' | 'expiresAt'> & { tool?: AgentEvent['tool'] };
    }
  | { decide: Omit<Decision, 'by'> & { by?: Decision['by'] } }
  | { phoneReply: { approvalId: string; text: string; duration: number } }
  | { tokenRace: { datasetId: string; duration: number } }
  | { toast: string }
);

export interface Scenario {
  id: string;
  title: string;
  /** seconds; when looping, the scenario restarts after this + loopGap */
  duration: number;
  sessions: { id: string; kind: AgentKind; title: string; cwd: string }[];
  datasets: TokenDataset[];
  timeline: ScenarioStep[];
}

export interface PlayOptions {
  loop?: boolean;
  speed?: number;
  loopGap?: number;
}

/** Deterministic replay so the demo video can be re-recorded with identical timing. */
export class ScenarioPlayer {
  private timers: NodeJS.Timeout[] = [];
  private raceTimer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private bus: Bus,
    private scenario: Scenario,
    private opts: PlayOptions = {},
  ) {
    for (const ds of scenario.datasets) bus.addDataset(ds);
  }

  start() {
    this.stop();
    this.running = true;
    this.bus.reset();
    for (const ds of this.scenario.datasets) this.bus.broadcast({ type: 'token_tick', datasetId: ds.id, t: 0 });
    const speed = this.opts.speed ?? 1;
    const kinds = new Map(this.scenario.sessions.map((s) => [s.id, s.kind]));

    for (const step of [...this.scenario.timeline].sort((a, b) => a.at - b.at)) {
      this.timers.push(setTimeout(() => this.run(step, kinds), (step.at * 1000) / speed));
    }
    if (this.opts.loop) {
      const total = this.scenario.duration + (this.opts.loopGap ?? 3);
      this.timers.push(setTimeout(() => this.running && this.start(), (total * 1000) / speed));
    }
  }

  stop() {
    this.running = false;
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    if (this.raceTimer) clearInterval(this.raceTimer);
  }

  private run(step: ScenarioStep, kinds: Map<string, AgentKind>) {
    if ('event' in step) {
      const meta = this.scenario.sessions.find((s) => s.id === step.event.sessionId);
      this.bus.ingest({
        title: step.event.type === 'session_start' ? meta?.title : undefined,
        cwd: step.event.type === 'session_start' ? meta?.cwd : undefined,
        ...step.event,
        kind: step.event.kind ?? kinds.get(step.event.sessionId) ?? 'generic',
        ts: Date.now(),
      });
    } else if ('approval' in step) {
      const { tool, ...req } = step.approval;
      // Result is ignored: the decision comes from a scripted `decide` step or a live web click.
      void this.bus.requestApproval({ ...req, timeoutSec: 600 }, tool);
    } else if ('decide' in step) {
      // No-op if the viewer already clicked Approve in the web UI.
      this.bus.decide({ by: 'telegram', ...step.decide });
    } else if ('phoneReply' in step) {
      const { approvalId, text, duration } = step.phoneReply;
      if (this.bus.getApproval(approvalId)) {
        this.bus.broadcast({ type: 'demo_phone_reply', approvalId, text, durationMs: duration * 1000 / (this.opts.speed ?? 1) });
      }
    } else if ('tokenRace' in step) {
      this.race(step.tokenRace.datasetId, step.tokenRace.duration);
    } else if ('toast' in step) {
      this.bus.broadcast({ type: 'toast', text: step.toast });
    }
  }

  /** Streams dataset time to clients so the bars "race" in real time. */
  private race(datasetId: string, duration: number) {
    const ds = this.scenario.datasets.find((d) => d.id === datasetId);
    if (!ds) return;
    const maxT = Math.max(...ds.variants.flatMap((v) => v.samples.map((s) => s.t)));
    const speed = this.opts.speed ?? 1;
    const started = Date.now();
    if (this.raceTimer) clearInterval(this.raceTimer);
    this.raceTimer = setInterval(() => {
      const p = Math.min(1, ((Date.now() - started) / 1000) * speed / duration);
      this.bus.broadcast({ type: 'token_tick', datasetId, t: p * maxT });
      if (p >= 1) clearInterval(this.raceTimer);
    }, 1000 / 20);
  }
}
