let pending: Promise<string | undefined> | undefined;

/** Strip the fragment before any network call; share one claim across StrictMode mounts. */
export function claimDashboardBootstrap(): Promise<string | undefined> {
  if (pending) return pending;
  const match = /^#token=([a-f0-9]{64})$/.exec(window.location.hash);
  if (!match) return Promise.resolve(undefined);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  pending = fetch('/api/operator/bootstrap/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: match[1] }) })
    .then(async response => {
      if (!response.ok) throw new Error('Authorization expired. Run agentmast open to reopen the dashboard.');
      const value = await response.json() as { token?: unknown };
      if (typeof value.token !== 'string' || !/^[a-f0-9]{64}$/.test(value.token)) throw new Error('Invalid dashboard authorization.');
      return value.token;
    });
  return pending;
}
