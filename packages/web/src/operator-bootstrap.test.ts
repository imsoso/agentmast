import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

it('removes the one-use ticket before exchange and shares the request across repeated mounts', async () => {
  const ticket = 'a'.repeat(64); const credential = 'b'.repeat(64);
  const replaceState = vi.fn();
  const browser = { location: { hash: `#token=${ticket}`, pathname: '/', search: '?view=all' }, history: { replaceState } };
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ token: credential }) }));
  vi.stubGlobal('window', browser); vi.stubGlobal('fetch', fetcher);
  const { claimDashboardBootstrap } = await import('./operator-bootstrap');
  const first = claimDashboardBootstrap(); const second = claimDashboardBootstrap();
  expect(replaceState).toHaveBeenCalledWith(null, '', '/?view=all');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(await first).toBe(credential);
  expect(await second).toBe(credential);
});

it('never sends malformed fragments and rejects an expired exchange', async () => {
  const browser = { location: { hash: '#token=not-a-token', pathname: '/', search: '' }, history: { replaceState: vi.fn() } };
  const fetcher = vi.fn(async () => ({ ok: false }));
  vi.stubGlobal('window', browser); vi.stubGlobal('fetch', fetcher);
  const { claimDashboardBootstrap } = await import('./operator-bootstrap');
  expect(await claimDashboardBootstrap()).toBeUndefined();
  expect(fetcher).not.toHaveBeenCalled();
  browser.location.hash = `#token=${'a'.repeat(64)}`;
  await expect(claimDashboardBootstrap()).rejects.toThrow('expired');
});
