import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_APPROVAL_REPLY_LENGTH } from '@agentdeck/shared';
import type { DeckState, PhoneMessage } from '../ws';
import { RISK_STYLE } from '../format';
import type { OnDecide } from './ApprovalList';
import { Icon } from './Icon';

function decisionLabel({ approval, decision }: PhoneMessage) {
  if (!decision) return;
  if (decision.by === 'timeout') return { label: 'Timed out · Return to terminal', style: 'text-amber-200' };
  if (decision.by === 'session_end') return { label: 'Session ended', style: 'text-zinc-300' };
  if (decision.by === 'cancelled') return { label: 'Cancelled', style: 'text-zinc-300' };
  if (decision.action === 'defer') return { label: 'Continue in Codex', style: 'text-zinc-300' };

  const result = { approve: 'Approved', reject: 'Rejected', reply: 'Reply sent' }[decision.action];
  const via = decision.by === 'telegram' ? ' · via Telegram' : decision.by === 'web' ? ' · via Web' : '';
  const time = decision.resolvedAt === undefined ? '' : ` · ${(Math.max(0, decision.resolvedAt - approval.createdAt) / 1000).toFixed(1)}s`;
  return { label: result + time + via, style: decision.action === 'reject' ? 'text-zinc-300' : 'text-emerald-200' };
}

function ReplayTyping({ text, durationMs }: { text: string; durationMs: number }) {
  const reducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(0);
  const characters = Array.from(text);
  const length = characters.length;

  useEffect(() => {
    if (reducedMotion || !length) return;
    const start = performance.now();
    let frame = 0;
    function tick(now: number) {
      const fraction = Math.min(1, (now - start) / durationMs);
      setVisible(Math.ceil(fraction * length));
      if (fraction < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [durationMs, length, reducedMotion]);

  return <p className="phone-input min-h-10" aria-label={text}>{reducedMotion ? text : characters.slice(0, visible).join('')}<span aria-hidden="true" className="phone-caret" /></p>;
}

export function PhoneMock({ messages, replayReply, connected, onDecide }: {
  messages: PhoneMessage[];
  replayReply?: DeckState['demoReply'];
  connected: boolean;
  onDecide: OnDecide;
}) {
  const [reply, setReply] = useState<{ approvalId: string; text: string }>();
  const feed = useRef<HTMLOListElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const manualTarget = reply && messages.find(message => message.approval.id === reply.approvalId && !message.decision);
  const replayTarget = replayReply && messages.find(message => message.approval.id === replayReply.approvalId && !message.decision);
  const target = manualTarget ?? replayTarget;
  const targetId = target?.approval.id;
  const pending = messages.filter(message => !message.decision).length;

  useEffect(() => {
    if (reply && !manualTarget) setReply(undefined);
  }, [reply, manualTarget]);

  useLayoutEffect(() => {
    if (manualTarget) input.current?.focus({ preventScroll: true });
  }, [manualTarget?.approval.id]);

  useLayoutEffect(() => {
    if (!feed.current) return;
    if (targetId) {
      const item = Array.from(feed.current.children).find(child => child.getAttribute('data-approval-id') === targetId);
      const bounds = feed.current.getBoundingClientRect();
      if (item) {
        const targetBounds = item.getBoundingClientRect();
        if (targetBounds.top < bounds.top) feed.current.scrollTop += targetBounds.top - bounds.top - 12;
        else if (targetBounds.bottom > bounds.bottom) feed.current.scrollTop += targetBounds.bottom - bounds.bottom + 12;
      }
    } else {
      feed.current.scrollTop = feed.current.scrollHeight;
    }
  }, [messages, targetId]);

  function sendReply(event: FormEvent) {
    event.preventDefault();
    const text = reply?.text.trim();
    if (manualTarget && text && connected) onDecide(manualTarget.approval.id, 'reply', text);
  }

  return (
    <section aria-labelledby="phone-title" className="phone-panel panel rounded-2xl px-4 pt-4 sm:px-5 xl:px-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Icon name="phone" className="size-4 text-sky-300" />
          <h2 id="phone-title" className="section-title">Telegram preview</h2>
        </div>
        <span className="rounded-md border border-sky-400/20 bg-sky-400/10 px-2 py-1 font-mono text-[10px] font-medium uppercase tracking-wider text-sky-200">Simulated</span>
      </div>
      <div className="phone-frame">
        <div className="phone-screen">
          <div className="phone-hardware" aria-hidden="true"><span /></div>
          <div className="phone-chat-header">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-sky-500 text-white"><Icon name="send" className="size-4.5" /></span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-slate-50">AgentMast Bot</p>
              <p className="text-[11px] text-sky-200/80">{pending ? `${pending} pending ${pending === 1 ? 'approval' : 'approvals'}` : 'Telegram bot'}</p>
            </div>
          </div>

          <ol ref={feed} className="phone-feed" aria-label="Approval messages">
            {!messages.length && (
              <li className="m-auto max-w-52 rounded-xl bg-slate-950/55 px-3 py-2 text-center text-xs leading-relaxed text-slate-200">
                Approval requests will appear in this chat.
              </li>
            )}
            <AnimatePresence initial={false}>
              {messages.map(message => {
                const { approval, sessionTitle, decision } = message;
                const outcome = decisionLabel(message);
                return (
                  <motion.li key={approval.id} data-approval-id={approval.id}
                    initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
                    <div className="phone-bubble">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-xs font-semibold text-sky-200" title={sessionTitle}>{sessionTitle}</p>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase ${RISK_STYLE[approval.risk]}`}>{approval.risk}</span>
                      </div>
                      <p className="mt-1 text-sm font-medium text-slate-100">{approval.summary}</p>
                      <code className="mt-1 block break-all font-mono text-[11px] text-slate-300">{approval.detail.command ?? approval.detail.filePath ?? approval.detail.tool}</code>
                      {outcome && (
                        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className={`mt-2 flex items-center gap-1.5 border-t border-slate-600/60 pt-2 text-[11px] font-medium ${outcome.style}`}>
                          <Icon name={decision?.action === 'approve' ? 'check' : decision?.action === 'reply' ? 'reply' : decision?.by === 'timeout' ? 'clock' : 'close'} className="size-3.5 shrink-0" />
                          {outcome.label}
                        </motion.p>
                      )}
                    </div>
                    {!decision && (
                      <div className="phone-actions">
                        <button type="button" disabled={!connected} onClick={() => onDecide(approval.id, 'approve')}><Icon name="check" className="size-3.5" />Approve</button>
                        <button type="button" disabled={!connected} onClick={() => onDecide(approval.id, 'reject')}>Reject</button>
                        <button type="button" disabled={!connected} aria-expanded={targetId === approval.id}
                          onClick={() => setReply(current => current?.approvalId === approval.id ? undefined : { approvalId: approval.id, text: '' })}>
                          <Icon name="reply" className="size-3.5" />Reply
                        </button>
                      </div>
                    )}
                    {decision?.action === 'reply' && decision.text && (
                      <p className="phone-outgoing">{decision.text} <Icon name="check" className="ml-1 inline size-3.5 text-sky-200" /></p>
                    )}
                  </motion.li>
                );
              })}
            </AnimatePresence>
          </ol>

          <AnimatePresence initial={false}>
            {target && (
              <motion.form key={targetId} className="phone-composer" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }} transition={{ duration: 0.18 }} onSubmit={sendReply}>
                <div className="mb-2 flex items-center gap-2 text-xs text-sky-200">
                  <Icon name="reply" className="size-3.5 shrink-0" />
                  <span className="truncate">Replying to <strong>{target.sessionTitle}</strong></span>
                  {manualTarget && (
                    <button type="button" aria-label="Cancel reply" className="ml-auto rounded p-0.5 text-slate-300 hover:text-white" onClick={() => setReply(undefined)}>
                      <Icon name="close" className="size-4" />
                    </button>
                  )}
                </div>
                <div className="flex items-end gap-2">
                  {manualTarget ? (
                    <textarea ref={input} rows={2} maxLength={MAX_APPROVAL_REPLY_LENGTH} aria-label="Telegram reply" placeholder="Write a reply…" className="phone-input resize-none"
                      value={reply?.text ?? ''} onChange={event => setReply({ approvalId: manualTarget.approval.id, text: event.target.value })} />
                  ) : replayReply && <ReplayTyping key={replayReply.approvalId} text={replayReply.text} durationMs={replayReply.durationMs} />}
                  <button type="submit" aria-label="Send Telegram reply" disabled={!manualTarget || !connected || !reply?.text.trim()}
                    className="grid size-9 shrink-0 place-items-center rounded-full bg-sky-400 text-slate-950 hover:bg-sky-300 disabled:opacity-55">
                    <Icon name="send" className="size-4.5" />
                  </button>
                </div>
              </motion.form>
            )}
          </AnimatePresence>
          <div className="phone-home" aria-hidden="true"><span /></div>
        </div>
      </div>
    </section>
  );
}
