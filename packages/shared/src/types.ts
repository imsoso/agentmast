export type AgentKind = 'claude-code' | 'codex' | 'zcode' | 'antigravity' | 'generic';

export type SessionStatus =
  | 'idle'
  | 'running'
  | 'waiting_approval'
  | 'waiting_terminal'
  | 'waiting_input'
  | 'turn_done'
  | 'done';

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

export const TOKEN_FIELDS = ['input', 'output', 'cacheRead', 'cacheCreation'] as const satisfies readonly (keyof TokenUsage)[];

export interface Session {
  id: string;
  managed?: boolean;
  managedThreadId?: string;
  kind: AgentKind;
  title: string;
  cwd: string;
  status: SessionStatus;
  startedAt: number;
  lastEventAt: number;
  /** e.g. "Edit src/api.ts" / "Bash: pnpm test" */
  lastAction?: string;
  /** Bounded excerpt held in memory for the local dashboard. */
  lastReply?: string;
  /** Count of pending Codex questions or interactive question calls. */
  pendingInputCount?: number;
  pendingApprovalIds: string[];
  nativeApprovalPending?: boolean;
  tokens: Partial<TokenUsage>;
}

export type AgentEventType =
  | 'session_start'
  | 'prompt'
  | 'tool_pre'
  | 'tool_post'
  | 'notify'
  | 'stop'
  | 'interrupt'
  | 'session_end'
  | 'usage'
  | 'reply_preview'
  | 'input_status'
  | 'approval_request'
  | 'approval_resolved';

/** Every adapter (hooks / pty / replay) normalizes into this shape. */
export interface AgentEvent {
  sessionId: string;
  kind: AgentKind;
  ts: number;
  type: AgentEventType;
  title?: string;
  cwd?: string;
  tool?: { name: string; input: unknown };
  usage?: Partial<TokenUsage>;
  /** Transcript collectors send cumulative totals. Replay can still emit individual increments. */
  usageMode?: 'total';
  text?: string;
  replyPreview?: string;
  pendingInputCount?: number;
  /** Internal identifier for a native interactive question tool call. */
  inputCallId?: string;
  approvalId?: string;
  approvalFallback?: boolean;
  turnId?: string;
  notifyKind?: 'permission_prompt' | 'idle_prompt' | 'other';
}

export type RiskLevel = 'low' | 'medium' | 'high' | 'unrated';

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  createdAt: number;
  expiresAt: number;
  risk: RiskLevel;
  /** one-line summary, used as Telegram card title */
  summary: string;
  ruleId?: string;
  origin?: 'codex' | 'zcode' | 'claude-code' | 'antigravity';
  permissionSuggestions?: Array<{ id: string; display: string }>;
  detail: { tool: string; command?: string; filePath?: string; diffPreview?: string; context?: string; description?: string };
}

/** Interactive questions are ephemeral and never written to the event log. */
export interface InputQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: boolean;
}
export interface InputRequest {
  id: string;
  sessionId: string;
  origin: 'claude-code';
  questions: InputQuestion[];
  expiresAt: number;
}

export type DecisionAction = 'approve' | 'reject' | 'reply' | 'defer';
export const MAX_APPROVAL_REPLY_LENGTH = 2000;

export interface Decision {
  approvalId: string;
  action: DecisionAction;
  text?: string;
  suggestionId?: string;
  by: 'web' | 'telegram' | 'timeout' | 'session_end' | 'cancelled' | 'unavailable' | 'replay';
  resolvedAt?: number;
}

export interface TokenSample {
  t: number; // seconds since run start
  cumulative: number;
}

export interface TokenVariant {
  id: string;
  label: string;
  samples: TokenSample[];
  totals: TokenUsage & { costUsd?: number };
}

export interface TokenDataset {
  id: string;
  task: string;
  model: string;
  metric: 'cost_usd' | 'context_tokens';
  meta?: { runs: number; commit?: string; command?: string; recordedAt?: string; claudeCodeVersion?: string };
  /** budget used to draw the "limit" progress bar */
  limitBudget: number;
  /** true = recorded benchmark runs; false = simulated */
  measured: boolean;
  variants: TokenVariant[];
}

/** daemon -> clients */
export type ServerMessage =
  | { type: 'snapshot'; mode: 'live' | 'demo'; sessions: Session[]; approvals: ApprovalRequest[]; inputRequests?: InputRequest[]; authorized?: boolean; authRejected?: boolean }
  | { type: 'session_update'; session: Session }
  | { type: 'session_removed'; sessionId: string }
  | { type: 'input_request'; request: InputRequest }
  | { type: 'input_resolved'; id: string; outcome: 'answered' | 'native' }
  | { type: 'approval_created'; approval: ApprovalRequest }
  | { type: 'approval_resolved'; decision: Decision }
  | { type: 'token_dataset'; dataset: TokenDataset }
  | { type: 'token_tick'; datasetId: string; t: number }
  | { type: 'demo_phone_reply'; approvalId: string; text: string; durationMs: number }
  | { type: 'toast'; text: string };

/** clients -> daemon */
export type ClientMessage =
  | { type: 'answer_input'; id: string; answers?: string[] }
  | { type: 'decide'; decision: Pick<Decision, 'approvalId' | 'action' | 'text' | 'suggestionId'>; source?: 'phone_mock' }
  | { type: 'hello'; role: 'web' | 'pty'; supportsInput?: boolean; operatorToken?: string }
  | { type: 'demo_restart' };
