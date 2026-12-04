import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { TOKEN_FIELDS, type ApprovalRequest, type InputRequest, type Session } from '@agentdeck/shared';
import { fmtElapsed, fmtTokens, isSessionDone, isSessionStale, KIND_LABEL, reportedTokenTotal, STATUS } from '../format';
import { ApprovalList, type OnDecide } from './ApprovalList';
import { AgentIcon, Icon } from './Icon';
import { InputRequestForm } from './InputRequestForm';

interface Props {
  session: Session;
  approvals: ApprovalRequest[];
  inputRequests: InputRequest[];
  onAnswerInput: (id: string, answers?: string[]) => void;
  connected: boolean;
  now: number;
  compact?: boolean;
  onDecide: OnDecide;
  shortcutApprovalId?: string;
  focusedApproval?: string;
  onApprovalFocused?: () => void;
  onCodexApprove?: (sessionId: string) => void;
  codexApproveUnavailable?: boolean;
}

const TOKEN_LABELS = { input: 'Input', output: 'Output', cacheRead: 'Cache read', cacheCreation: 'Cache write' };

export function SessionCard({ session, approvals, inputRequests, onAnswerInput, connected, now, compact, onDecide, shortcutApprovalId, focusedApproval, onApprovalFocused, onCodexApprove, codexApproveUnavailable }: Props) {
  const st = STATUS[session.status];
  const reduceMotion = useReducedMotion();
  const waiting = session.status === 'waiting_approval';
  const terminal = session.status === 'waiting_terminal';
  const compactCard = compact && !waiting && !terminal;
  const stale = isSessionStale(session, now);
  const total = reportedTokenTotal(session.tokens);
  const pendingInput = session.pendingInputCount ?? 0;
  const done = isSessionDone(session.status);
  const elapsed = (done ? session.lastEventAt : now) - session.startedAt;

  return (
    <motion.article
      id={`session-${session.id}`}
      tabIndex={-1}
      layout="position"
      initial={{ opacity: 0, y: 12 }}
      animate={waiting && !stale && !reduceMotion ? { opacity: 1, y: 0, x: [0, -5, 5, -3, 3, 0] } : { opacity: 1, y: 0, x: 0 }}
      transition={{ duration: 0.45 }}
      className={`session-card relative flex min-w-0 flex-col rounded-2xl border ${compactCard ? 'p-3.5 sm:p-4' : 'p-4 sm:p-5 xl:p-6'} ${st.border} ${st.glow} ${waiting && !stale ? 'ring-pulse' : ''}`}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-700/70 bg-zinc-800/75 px-2 py-1 font-mono text-[10px] font-semibold uppercase leading-none tracking-wider text-zinc-300">
              <AgentIcon kind={session.kind} className="size-3" />
              <span>{KIND_LABEL[session.kind]}</span>
            </span>
            {session.managed && <span className="text-xs text-zinc-400">Managed</span>}
            <span className="truncate font-mono text-xs text-zinc-400" title={session.cwd}>{session.cwd}</span>
          </div>
          <h3 className="mt-2.5 break-words text-lg font-semibold tracking-tight xl:text-[22px]">{session.title}</h3>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          {(!done || !pendingInput) && (
            <motion.div
              key={session.status}
              initial={{ scale: 0.85, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className={`flex shrink-0 items-center gap-2 rounded-full border border-current/20 bg-zinc-900/75 px-2.5 py-1.5 text-xs font-medium ${st.text}`}
            >
              {done ? <Icon name="check" className="size-3.5" /> : (
                <span className={`size-1.5 rounded-full ${st.dot} ${!stale && (session.status === 'running' || waiting) ? 'breathe' : ''}`} />
              )}
              {st.label}{waiting && approvals.length > 1 ? ` · ${approvals.length}` : ''}
            </motion.div>
          )}
          {pendingInput > 0 && (
            <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2.5 py-1.5 text-xs font-medium text-sky-300" title={inputRequests.length ? 'Answer here or in Claude Code' : `Answer in ${KIND_LABEL[session.kind]}`}>
              Needs input{pendingInput > 1 ? ` · ${pendingInput}` : ''}
            </span>
          )}
        </div>
      </div>

      <div className={`relative overflow-hidden rounded-lg border border-zinc-800/90 bg-black/35 px-3 font-mono text-[12px] text-zinc-300 ${compactCard ? 'mt-3 h-9 leading-[34px]' : 'mt-4 h-10 leading-[38px]'}`} title={session.lastAction}>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={session.lastAction ?? 'none'}
            initial={{ y: 20, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: -20, opacity: 0 }}
            transition={{ duration: 0.25 }}
            className="truncate"
          >
            <span className={`mr-1.5 ${st.text}`}>›</span>
            {session.lastAction ?? 'Waiting for activity'}
          </motion.div>
        </AnimatePresence>
      </div>

      {compactCard && session.lastReply && (
        <details className="group/reply mt-2.5 rounded-lg border border-zinc-800/80 px-2.5 text-xs text-zinc-300">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-2 focus-visible:outline-2 focus-visible:outline-emerald-400 [&::-webkit-details-marker]:hidden">
            <span className="shrink-0 font-medium text-zinc-400">Last reply</span>
            <span className="min-w-0 flex-1 truncate group-open/reply:hidden">{session.lastReply}</span>
            <Icon name="chevron" className="ml-auto size-3.5 shrink-0 text-zinc-400 group-open/reply:rotate-180" />
          </summary>
          <p className="break-words pb-2.5 leading-relaxed">{session.lastReply}</p>
        </details>
      )}

      <AnimatePresence initial={false}>
        {waiting && approvals.length > 0 && (
          <motion.div key="approvals" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
            <ApprovalList approvals={approvals} connected={connected} onDecide={onDecide} shortcutApprovalId={shortcutApprovalId} focusedApproval={focusedApproval} onApprovalFocused={onApprovalFocused} />
          </motion.div>
        )}
      </AnimatePresence>

      {inputRequests.map(request => <InputRequestForm key={request.id} request={request} connected={connected} onAnswer={onAnswerInput} />)}

      {session.managed && <div id={`managed-content-${session.id}`} />}


      {pendingInput > 0 && inputRequests.length === 0 && !session.managedThreadId && (
        <div className="mt-4 rounded-xl border border-sky-400/25 bg-sky-400/5 px-3.5 py-3 text-sm text-sky-100">
          <p>{session.managed ? 'Pair this browser and answer in the managed session below.' : `Open this conversation in ${KIND_LABEL[session.kind]} to answer the question.`}</p>
          {session.kind === 'codex' && !session.managed && <p className="mt-1 text-xs text-sky-200/75">If the question is no longer visible, send a message there to continue.</p>}
        </div>
      )}

      {terminal && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-orange-500/25 bg-orange-400/5 px-3.5 py-3 text-sm text-orange-200">
          <Icon name="terminal" className="mt-0.5 size-4 shrink-0 text-orange-300" />
          <div>
            <p>Respond to the permission prompt {session.kind === 'codex' || session.kind === 'zcode' ? `in ${KIND_LABEL[session.kind]}` : 'in your terminal'}.</p>
            {session.kind === 'codex' && onCodexApprove && <button type="button" disabled={!connected} className="deck-button mt-2" onClick={() => onCodexApprove(session.id)}>Approve in AgentMast</button>}
            {session.kind === 'codex' && codexApproveUnavailable && <p role="status" className="mt-2 text-xs">暂不支持在网页审批此会话，请在 Codex 中处理。</p>}
          </div>
        </div>
      )}

      <div className="mt-auto pt-4">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2 border-t border-zinc-800/80 pt-3 text-xs text-zinc-400">
          <span className="tabular inline-flex items-center gap-1.5 font-mono" title="Session duration"><Icon name="clock" className="size-3.5" /> {fmtElapsed(elapsed)}</span>
          {stale && (
            <span className="inline-flex items-center gap-1 rounded-md border border-orange-500/25 bg-orange-400/10 px-1.5 py-0.5 text-orange-200"
              title={`No events for ${fmtElapsed(now - session.lastEventAt)}`}>
              <Icon name="warning" className="size-3.5" /> Stale <span className="sr-only">No events for more than 10 minutes</span>
            </span>
          )}
          {total !== undefined ? (
            <details className="ml-auto font-mono">
              <summary className="tabular ml-auto w-fit cursor-pointer rounded px-1 focus-visible:outline-2 focus-visible:outline-emerald-400">
                <span className="text-zinc-200">{fmtTokens(total)}</span> tokens
              </summary>
              <dl className="tabular mt-2 grid min-w-40 grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-lg border border-zinc-700 bg-zinc-900 p-3">
                {TOKEN_FIELDS.map(field => (
                  <div key={field} className="contents">
                    <dt>{TOKEN_LABELS[field]}</dt>
                    <dd className="text-right text-zinc-200">{session.tokens[field]?.toLocaleString('en-US') ?? '—'}</dd>
                  </div>
                ))}
              </dl>
            </details>
          ) : <span className="ml-auto font-mono">Token usage unavailable</span>}
        </div>
      </div>
    </motion.article>
  );
}
