import { GrammyError, type Bot } from 'grammy';
import type { AgentKind, Session } from '@agentdeck/shared';
import type { Bus } from '../daemon/bus.js';
import type { InputRequests } from '../daemon/input-requests.js';
import { botApiSignal, retryableTelegramError, telegramFailure } from './poll.js';

const labels: Record<AgentKind, string> = {
  'claude-code': 'Claude Code', codex: 'Codex', zcode: 'ZCode', antigravity: 'Antigravity', generic: 'CLI',
};
const IDLE_MS = 10 * 60_000;
const NOTICE_DELAY_MS = 1000;

interface Notice {
  session: Session;
  notifiedCount: number;
  messageIds: number[];
  remoteRequests: Set<string>;
  timer?: NodeJS.Timeout;
  busy: boolean;
  failures: number;
}

/** Notify only that input is needed; question and answer text stay out of this message. */
export function installTelegramInputNotices(bot: Bot, chatId: number, bus: Bus, report: (message: string) => void = console.warn, inputs?: InputRequests) {
  const delivery = new AbortController();
  const notices = new Map<string, Notice>();
  const remoteSessions = new Map<string, string>();

  function schedule(notice: Notice, delay = NOTICE_DELAY_MS) {
    if (notice.timer || notice.busy || notice.failures >= 4 || notice.remoteRequests.size || (notice.session.pendingInputCount ?? 0) <= notice.notifiedCount) return;
    notice.timer = setTimeout(() => {
      notice.timer = undefined;
      void send(notice);
    }, delay).unref();
  }

  async function send(notice: Notice) {
    const session = notice.session;
    const count = session.pendingInputCount ?? 0;
    if (delivery.signal.aborted || notices.get(session.id) !== notice || !count || notice.remoteRequests.size
      || Date.now() - session.lastEventAt >= IDLE_MS) return;
    notice.busy = true;
    const agent = labels[session.kind] ?? 'agent';
    const project = session.cwd.split(/[/\\]+/).filter(Boolean).at(-1)?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, 120);
    const recovery = session.kind === 'codex' ? '\nIf the question is no longer visible, send a message there to continue.' : '';
    const text = `AgentMast · Input needed\n${project ? `${agent} · ${project}` : agent}\nOpen this conversation in ${agent} to answer.${recovery}`;
    try {
      const sent = await bot.api.sendMessage(chatId, text, {}, botApiSignal(delivery.signal));
      if (notices.get(session.id) !== notice || !(notice.session.pendingInputCount ?? 0)) {
        void bot.api.editMessageText(chatId, sent.message_id, 'AgentMast · Input is no longer pending.', {}, botApiSignal(delivery.signal)).catch(() => {});
      } else {
        notice.messageIds.push(sent.message_id);
        notice.notifiedCount = Math.min(count, notice.session.pendingInputCount ?? 0);
        notice.failures = 0;
      }
    } catch (error) {
      if (!delivery.signal.aborted) {
        notice.failures++;
        if (notice.failures === 1) report(telegramFailure(error));
        if (notice.failures < 4 && retryableTelegramError(error) && notices.get(session.id) === notice) {
          const delay = error instanceof GrammyError && error.parameters.retry_after
            ? error.parameters.retry_after * 1000 : 1000 * 2 ** (notice.failures - 1);
          notice.busy = false;
          schedule(notice, delay);
          return;
        }
      }
    } finally {
      notice.busy = false;
    }
    if (notice.failures === 0 && notices.get(session.id) === notice) schedule(notice);
  }

  function update(session: Session) {
    const count = session.pendingInputCount ?? 0;
    let notice = notices.get(session.id);
    if (!count || session.status === 'done') {
      if (!notice) return;
      notices.delete(session.id);
      clearTimeout(notice.timer);
      for (const messageId of notice.messageIds) {
        void bot.api.editMessageText(chatId, messageId, 'AgentMast · Input is no longer pending.', {}, botApiSignal(delivery.signal)).catch(() => {});
      }
      return;
    }
    if (!notice) {
      notice = { session, notifiedCount: 0, messageIds: [],
        remoteRequests: new Set([...remoteSessions].filter(([, id]) => id === session.id).map(([id]) => id)), busy: false, failures: 0 };
      notices.set(session.id, notice);
    }
    if (count > (notice.session.pendingInputCount ?? 0)) notice.failures = 0;
    notice.session = session;
    notice.notifiedCount = Math.min(notice.notifiedCount, count);
    schedule(notice);
  }

  function remoteStarted(id: string, sessionId: string) {
    remoteSessions.set(id, sessionId);
    const notice = notices.get(sessionId);
    if (!notice) return;
    notice.remoteRequests.add(id);
    clearTimeout(notice.timer);
    notice.timer = undefined;
  }

  const unsubscribe = bus.subscribe(message => {
    if (message.type === 'session_update') update(message.session);
    if (message.type === 'input_request') remoteStarted(message.request.id, message.request.sessionId);
    if (message.type === 'input_resolved') {
      const sessionId = remoteSessions.get(message.id);
      remoteSessions.delete(message.id);
      const notice = sessionId ? notices.get(sessionId) : undefined;
      if (notice) {
        notice.remoteRequests.delete(message.id);
        if (message.outcome === 'answered') notice.notifiedCount = notice.session.pendingInputCount ?? 0;
        else schedule(notice, 2000);
      }
    }
  });
  for (const session of bus.snapshot().sessions) update(session);
  for (const request of inputs?.list() ?? []) remoteStarted(request.id, request.sessionId);
  return () => {
    delivery.abort();
    unsubscribe();
    for (const notice of notices.values()) clearTimeout(notice.timer);
    notices.clear();
    remoteSessions.clear();
  };
}
