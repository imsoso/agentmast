import { useEffect, useState } from 'react';

type Challenge = { id: string; code: string; expiresAt: number; command: string };

export function OperatorPairingDialog({ onPaired, onDismiss }: { onPaired: (token: string) => void; onDismiss: () => void }) {
  const [challenge, setChallenge] = useState<Challenge>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeId: string | undefined;
    const post = (path: string, body: unknown) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    async function start() {
      setChallenge(undefined);
      setError('');
      try {
        const response = await post('/api/operator/pairing/begin', {});
        if (!response.ok) throw new Error('无法开始配对，请检查 AgentMast 是否正在运行。');
        const value = await response.json() as Challenge;
        if (cancelled) { void post('/api/operator/pairing/cancel', { id: value.id }).catch(() => {}); return; }
        activeId = value.id;
        setChallenge(value);
        setCopied(false);
        setCopyError(false);
        const poll = async () => {
          if (cancelled) return;
          try {
            const result = await post('/api/operator/pairing/claim', { id: value.id });
            if (cancelled) return;
            if (result.status === 202) { timer = setTimeout(poll, 1000); return; }
            if (result.status === 410) { onDismiss(); return; }
            if (!result.ok) throw new Error('配对码已过期，请重新获取。');
            const data = await result.json() as { status?: string; token?: unknown };
            if (data.status !== 'approved' || typeof data.token !== 'string' || !/^[a-f0-9]{64}$/.test(data.token)) throw new Error('配对结果无效。');
            if (!cancelled) onPaired(data.token);
          } catch (err) { if (!cancelled) setError(err instanceof Error ? err.message : '配对失败。'); }
        };
        timer = setTimeout(poll, 1000);
      } catch (err) { if (!cancelled) setError(err instanceof Error ? err.message : '配对失败。'); }
    }
    void start();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (activeId) void fetch('/api/operator/pairing/cancel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: activeId }), keepalive: true }).catch(() => {});
    };
  }, [attempt, onPaired, onDismiss]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') onDismiss(); };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [onDismiss]);

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" onMouseDown={event => { if (event.target === event.currentTarget) onDismiss(); }}>
    <div role="dialog" aria-modal="true" aria-labelledby="operator-pairing-title" className="w-full max-w-lg rounded-2xl border border-zinc-700 bg-zinc-900 p-5 shadow-2xl">
      <h2 id="operator-pairing-title" className="text-lg font-semibold">授权网页访问 Codex</h2>
      <p className="mt-2 text-sm text-zinc-300">为保护会话和审批内容，需要在本机确认一次。配对后，此浏览器会记住授权。</p>
      <p className="mt-2 text-xs text-zinc-400">当前在其他 Codex 客户端中运行的审批仍需在原客户端处理；配对不会接管活跃会话。</p>
      {challenge && !error && <div className="mt-4 space-y-2 text-sm"><p>在本机终端运行：</p><pre className="select-all whitespace-pre-wrap break-all rounded bg-black p-3 font-mono text-emerald-300">{challenge.command}</pre><button className="rounded bg-zinc-700 px-3 py-1.5" onClick={() => { if (!navigator.clipboard) { setCopyError(true); return; } void navigator.clipboard.writeText(challenge.command).then(() => { setCopied(true); setCopyError(false); }).catch(() => setCopyError(true)); }}>{copied ? '已复制' : '复制命令'}</button>{copyError && <p className="text-xs text-amber-300">无法复制，请手动选择命令。</p>}<p className="text-xs text-zinc-400">配对码两分钟内有效，确认后会自动连接。</p></div>}
      {!challenge && !error && <p className="mt-4 text-sm text-zinc-400">正在准备配对码…</p>}
      {error && <div className="mt-4 text-sm text-amber-300"><p role="alert">{error}</p><button className="mt-2 rounded bg-zinc-700 px-3 py-1.5" onClick={() => setAttempt(value => value + 1)}>重新获取配对码</button></div>}
      <div className="mt-5 flex justify-end"><button autoFocus className="rounded bg-zinc-700 px-3 py-1.5 text-sm" onClick={onDismiss}>暂不授权</button></div>
    </div>
  </div>;
}
