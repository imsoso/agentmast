/** Reauthenticate after a lost connection without retaining the old snapshot. */
export function connectManaged(token: string, handlers: {
  snapshot: (value: { threads: unknown[]; approvals: unknown[]; inputs: unknown[] }) => void;
  disconnected: () => void;
  invalid: () => void;
}): () => void {
  let disposed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let ws: WebSocket | undefined;
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  const connect = () => {
    if (disposed) return;
    const socket = new WebSocket(`${protocol}://${location.host}/managed/ws`);
    ws = socket;
    socket.onopen = () => { if (!disposed) socket.send(JSON.stringify({ type: 'authenticate', token, supportsApprovals: true, supportsInput: true })); };
    socket.onmessage = event => {
      try {
        const message = JSON.parse(event.data);
        if (!disposed && message.type === 'snapshot' && Array.isArray(message.threads) && Array.isArray(message.approvals)) {
          attempts = 0;
          handlers.snapshot({ threads: message.threads, approvals: message.approvals, inputs: Array.isArray(message.inputs) ? message.inputs : [] });
        }
      } catch { if (!disposed) handlers.invalid(); }
    };
    socket.onclose = () => {
      if (disposed) return;
      handlers.disconnected();
      retry = setTimeout(connect, Math.min(1000 * 2 ** Math.min(attempts++, 4), 10_000));
    };
  };
  connect();
  return () => { disposed = true; clearTimeout(retry); ws?.close(); };
}
