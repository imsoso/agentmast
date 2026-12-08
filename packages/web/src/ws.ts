import { useEffect, useReducer, useRef, useCallback } from 'react';
import { KIND_LABEL } from './format';
import type {
  ApprovalRequest,
  InputRequest,
  ClientMessage,
  Decision,
  ServerMessage,
  Session,
  TokenDataset,
} from '@agentdeck/shared';

export interface PhoneMessage {
  approval: ApprovalRequest;
  sessionTitle: string;
  decision?: Decision;
}

export interface DeckToast {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warning';
}

function decisionToast(decision: Decision, title: string, origin?: ApprovalRequest['origin']): Omit<DeckToast, 'id'> | undefined {
  const { action, by } = decision;
  if (by === 'session_end') return;
  if (by === 'cancelled') return { tone: 'info', text: `${title} · Approval cancelled` };
  const destination = origin ? KIND_LABEL[origin] : 'the terminal';
  if (by === 'timeout') return { tone: 'warning', text: `${title} · Approval timed out. Continue in ${destination}.` };
  if (action === 'defer') return { tone: 'info', text: `${title} · Continue in ${destination}` };
  const outcome = { approve: 'Approved', reject: 'Rejected', reply: 'Reply sent' }[action];
  const source = by === 'telegram' ? ' · via Telegram' : by === 'web' ? ' · via Web' : '';
  return { tone: action === 'reject' ? 'info' : 'success', text: `${title} · ${outcome}${source}` };
}

export interface DeckState {
  connected: boolean;
  authorized?: boolean;
  authRejected?: boolean;
  mode: 'live' | 'demo';
  sessions: Record<string, Session>;
  order: string[];
  approvals: Record<string, ApprovalRequest>;
  inputRequests: Record<string, InputRequest>;
  datasets: Record<string, TokenDataset>;
  raceT: Record<string, number>;
  toasts: DeckToast[];
  toastSequence: number;
  /** approval history rendered as a Telegram-like chat */
  phone: PhoneMessage[];
  demoReply?: Extract<ServerMessage, { type: 'demo_phone_reply' }>;
}

const initial: DeckState = {
  connected: false,
  mode: 'live',
  sessions: {},
  order: [],
  approvals: {},
  inputRequests: {},
  datasets: {},
  raceT: {},
  toasts: [],
  toastSequence: 0,
  phone: [],
};

type Action =
  | { type: 'connecting' }
  | { type: 'connected'; value: boolean }
  | { type: 'server'; msg: ServerMessage }
  | { type: 'dismiss_toast'; id: number };

function appendToast(state: DeckState, toast?: Omit<DeckToast, 'id'>) {
  if (!toast) return { toasts: state.toasts, toastSequence: state.toastSequence };
  const id = state.toastSequence + 1;
  return { toasts: [...state.toasts.slice(-2), { id, ...toast }], toastSequence: id };
}

function reducer(state: DeckState, action: Action): DeckState {
  if (action.type === 'connecting') return { ...state, connected: false, authorized: undefined, authRejected: false };
  if (action.type === 'connected') return { ...state, connected: action.value };
  if (action.type === 'dismiss_toast') return { ...state, toasts: state.toasts.filter((t) => t.id !== action.id) };

  const msg = action.msg;
  switch (msg.type) {
    case 'snapshot': {
      const sessions = Object.fromEntries(msg.sessions.map((s) => [s.id, s]));
      return {
        ...state,
        mode: msg.mode,
        authorized: msg.authorized,
        authRejected: msg.authRejected,
        sessions,
        order: msg.sessions.map((s) => s.id),
        approvals: Object.fromEntries(msg.approvals.map((a) => [a.id, a])),
        inputRequests: Object.fromEntries((msg.inputRequests ?? []).map(request => [request.id, request])),
        phone: msg.approvals.map((a) => ({ approval: a, sessionTitle: sessions[a.sessionId]?.title ?? a.sessionId })),
        demoReply: undefined,
        toasts: [],
      };
    }
    case 'session_update': {
      const s = msg.session;
      return {
        ...state,
        sessions: { ...state.sessions, [s.id]: s },
        order: state.order.includes(s.id) ? state.order : [...state.order, s.id],
      };
    }
    case 'session_removed': {
      const { [msg.sessionId]: _, ...rest } = state.sessions;
      return { ...state, sessions: rest, order: state.order.filter((id) => id !== msg.sessionId) };
    }
    case 'input_request':
      return { ...state, inputRequests: { ...state.inputRequests, [msg.request.id]: msg.request } };
    case 'input_resolved': {
      const { [msg.id]: _, ...inputRequests } = state.inputRequests;
      return { ...state, inputRequests };
    }
    case 'approval_created':
      return {
        ...state,
        approvals: { ...state.approvals, [msg.approval.id]: msg.approval },
        phone: [
          ...state.phone.filter((message, index) => !message.decision || index >= state.phone.length - 5),
          { approval: msg.approval, sessionTitle: state.sessions[msg.approval.sessionId]?.title ?? msg.approval.sessionId },
        ],
      };
    case 'approval_resolved': {
      const { [msg.decision.approvalId]: approval, ...rest } = state.approvals;
      return {
        ...state,
        approvals: rest,
        ...appendToast(state, approval && decisionToast(msg.decision, state.sessions[approval.sessionId]?.title ?? approval.sessionId, approval.origin)),
        demoReply: state.demoReply?.approvalId === msg.decision.approvalId ? undefined : state.demoReply,
        phone: state.phone.map((p) => (p.approval.id === msg.decision.approvalId ? { ...p, decision: msg.decision } : p)),
      };
    }
    case 'token_dataset':
      return { ...state, datasets: { ...state.datasets, [msg.dataset.id]: msg.dataset } };
    case 'token_tick':
      return { ...state, raceT: { ...state.raceT, [msg.datasetId]: msg.t } };
    case 'demo_phone_reply':
      return state.approvals[msg.approvalId] ? { ...state, demoReply: msg } : state;
    case 'toast':
      return { ...state, ...appendToast(state, { tone: 'info', text: msg.text }) };
  }
  return state;
}

export function useDeck(operatorToken = '') {
  const [state, dispatch] = useReducer(reducer, initial);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;
    dispatch({ type: 'connecting' });
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        if (!closed) {
          ws.send(JSON.stringify({ type: 'hello', role: 'web', supportsInput: true, ...(operatorToken ? { operatorToken } : {}) }));
          dispatch({ type: 'connected', value: true });
        }
      };
      ws.onmessage = (e) => { if (!closed) dispatch({ type: 'server', msg: JSON.parse(e.data) as ServerMessage }); };
      ws.onclose = () => {
        if (closed) return;
        dispatch({ type: 'connected', value: false });
        retry = setTimeout(connect, 1000);
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      wsRef.current?.close();
    };
  }, [operatorToken]);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  const dismissToast = useCallback((id: number) => dispatch({ type: 'dismiss_toast', id }), []);

  return { state, send, dismissToast };
}
