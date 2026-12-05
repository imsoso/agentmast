import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '0.1.1';
const here = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv: string[]) {
  const [cmd = 'help', ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--') {
      positional.push(...rest.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (rest[i + 1] && !rest[i + 1].startsWith('--')) flags[k] = rest[++i];
      else flags[k] = true;
    } else positional.push(a);
  }
  return { cmd, flags, positional };
}

function webDir(): string | undefined {
  // published: dist/web ; dev (tsx): ../../web/dist
  const candidates = [join(here, 'web'), resolve(here, '../../web/dist')];
  return candidates.find((d) => existsSync(join(d, 'index.html')));
}

function openBrowser(url: string) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => console.error('Could not open the dashboard browser.'));
    child.unref();
  } catch {
    /* headless environments: just print the URL */
  }
}

const banner = (url: string, extra = '') =>
  console.log(`\n  ▣ AgentMast v${VERSION}${extra}\n  ➜ ${url}\n`);

async function cmdUp(flags: Record<string, string | boolean>) {
  const [{ Bus }, { startServer }, { DEFAULT_PORT, loadOrCreateToken, stateDir, writeAtomically }] = await Promise.all([
    import('./daemon/bus.js'),
    import('./daemon/server.js'),
    import('./local-state.js'),
  ]);
  const port = Number(flags.port ?? DEFAULT_PORT);
  if (flags.port === true || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
  const benchmarkPath = flags.benchmark;
  if (benchmarkPath === true || benchmarkPath === '') throw new Error('Expected a JSON file after --benchmark');
  const benchmark = typeof benchmarkPath === 'string'
    ? await (await import('./tokens/benchmark.js')).loadBenchmark(benchmarkPath)
    : undefined;
  const token = loadOrCreateToken();
  const bus = new Bus({ mode: 'live', persist: true });
  if (benchmark) bus.addDataset(benchmark);
  const approvalTimeoutSec = flags['approval-timeout'] === undefined ? undefined : Number(flags['approval-timeout']);
  if (flags['approval-timeout'] === true) throw new Error('Expected seconds after --approval-timeout');
  const [{ OperatorCredentials }, { SharedSessions }, { ProxyTelegramSessions }] = await Promise.all([import('./codex/operator-credentials.js'), import('./codex/shared-sessions.js'), import('./codex/proxy-telegram-sessions.js')]);
  const sharedSessions = new SharedSessions();
  const proxySessions = new ProxyTelegramSessions();
  let bridgeStart: Promise<import('./codex/bridge-process.js').BridgeProcess> | undefined;
  let stopping = false;
  const openCodexBridge = async () => {
    if (stopping) throw new Error('Daemon is stopping');
    if (bridgeStart) {
      const current = bridgeStart;
      if ((await current).closed && bridgeStart === current) bridgeStart = undefined;
    }
    if (stopping) throw new Error('Daemon is stopping');
    if (!bridgeStart) {
      const starting = Promise.all([import('./codex/bridge-process.js'), import('./codex/executable.js')]).then(([{ BridgeProcess }, { codexExecutable }]) => BridgeProcess.start(proxySessions, codexExecutable()));
      bridgeStart = starting;
      void starting.catch(() => { if (bridgeStart === starting) bridgeStart = undefined; });
    }
    const bridge = await bridgeStart;
    if (stopping || bridge.closed) throw new Error('Codex bridge unavailable');
    return { url: bridge.url, token: bridge.token };
  };
  const operatorCredentials = new OperatorCredentials(stateDir());
  const srv = await startServer({ bus, port, token, operatorCredentials, sharedSessions, proxySessions, openCodexBridge, approvalTimeoutSec, webDir: webDir() });
  try {
    writeAtomically(join(stateDir(), 'port'), `${new URL(srv.url).port}\n`);
  } catch (error) {
    srv.close();
    throw error;
  }
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const closeBridge = bridgeStart ? bridgeStart.then(bridge => bridge.close()) : Promise.resolve();
    void Promise.allSettled([sharedSessions.close(), closeBridge]).then(results => {
      if (results.some(result => result.status === 'rejected')) console.error('Could not confirm managed Codex process exit.');
    }).finally(() => { srv.close(); process.exit(0); });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  banner(srv.url, ' — live mode');
  if (!flags['no-open']) openBrowser(`${srv.url}/#token=${srv.issueBootstrap()}`);
  void import('./telegram/config.js').then(async ({ loadTelegramConfig }) => {
    const telegram = loadTelegramConfig();
    if (telegram) {
      const [{ runTelegram }, { mergeManagedSessions }] = await Promise.all([import('./telegram/bot.js'), import('./telegram/managed-sessions.js')]);
      await runTelegram(telegram, bus, srv.routing, srv.inputs, mergeManagedSessions(sharedSessions, proxySessions));
    }
  }).catch(error => console.warn(error instanceof Error ? error.message : 'Telegram integration stopped.'));
}

async function cmdDemo(flags: Record<string, string | boolean>) {
  const [{ Bus }, { startServer }, { ScenarioPlayer }, { scenarios }] = await Promise.all([
    import('./daemon/bus.js'),
    import('./daemon/server.js'),
    import('./adapters/replay.js'),
    import('./scenarios/video.js'),
  ]);
  const port = Number(flags.port ?? 7788);
  const host = flags.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '0.0.0.0') throw new Error('Demo host must be 127.0.0.1 or 0.0.0.0');
  const name = String(flags.scenario ?? 'video');
  const scenario = scenarios[name];
  if (!scenario) {
    console.error(`Unknown scenario "${name}". Available: ${Object.keys(scenarios).join(', ')}`);
    process.exit(1);
  }
  const bus = new Bus({ mode: 'demo' });
  const player = new ScenarioPlayer(bus, scenario, {
    loop: Boolean(flags.loop),
    speed: Number(flags.speed ?? 1),
  });
  const delayMs = Number(flags.delay ?? 1.5) * 1000;
  const srv = await startServer({
    bus,
    port,
    host,
    webDir: webDir(),
    // start the timeline once a browser is watching, so recordings begin cleanly
    onFirstWebClient: () => setTimeout(() => player.start(), delayMs),
    onClientMessage: (msg) => {
      if (msg.type === 'demo_restart') player.start();
    },
  });
  const url = host === '0.0.0.0' ? srv.url.replace('0.0.0.0', '127.0.0.1') : srv.url;
  banner(url, ` — demo "${scenario.id}" (press R in the page to restart)`);
  if (!flags['no-open']) openBrowser(url);
}

async function cmdCodex(args: string[]) {
  if (args.some(arg => arg === '--remote' || arg.startsWith('--remote=') || arg === '--remote-auth-token-env' || arg.startsWith('--remote-auth-token-env='))) {
    throw new Error('AgentMast supplies the Codex remote connection options.');
  }
  const { readDaemonPort, readToken } = await import('./local-state.js');
  const response = await fetch(`http://127.0.0.1:${readDaemonPort()}/api/codex/bridge`, {
    method: 'POST', headers: { 'x-agentdeck-token': readToken() }, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Codex bridge unavailable. Start agentmast up and check that Codex is installed.');
  const result = await response.json() as { url?: unknown; token?: unknown };
  if (typeof result.url !== 'string' || typeof result.token !== 'string' || !/^[a-f0-9]{64}$/.test(result.token)) throw new Error('Invalid Codex bridge response');
  let url: URL;
  try { url = new URL(result.url); } catch { throw new Error('Invalid Codex bridge response'); }
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid Codex bridge response');
  const hasCwd = args.some(arg => arg === '-C' || arg.startsWith('-C') && arg.length > 2 || arg === '--cd' || arg.startsWith('--cd='));
  const { codexExecutable } = await import('./codex/executable.js');
  const child = spawn(codexExecutable(), ['--remote', url.href, '--remote-auth-token-env', 'AGENTMAST_CODEX_PROXY_TOKEN', ...(!hasCwd ? ['--cd', process.cwd()] : []), ...args], {
    stdio: 'inherit', env: { ...process.env, AGENTMAST_CODEX_PROXY_TOKEN: result.token },
  });
  const exitCode = await new Promise<number>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveExit(code ?? (signal ? 1 : 0)));
  });
  process.exitCode = exitCode;
}

async function cmdOpen() {
  const { readDaemonPort, readToken } = await import('./local-state.js');
  const url = `http://127.0.0.1:${readDaemonPort()}`;
  const response = await fetch(`${url}/api/operator/bootstrap/issue`, { method: 'POST', headers: { 'x-agentdeck-token': readToken() }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Could not open the dashboard. Start agentmast up first.');
  const value = await response.json() as { ticket?: unknown };
  if (typeof value.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(value.ticket)) throw new Error('Invalid dashboard bootstrap response');
  openBrowser(`${url}/#token=${value.ticket}`);
  console.log(`Opening AgentMast at ${url}`);
}

async function cmdHooks(flags: Record<string, string | boolean>, install: boolean) {
  const { updateClaudeHooks, updateCodexHooks, updateZCodeHooks, updateAntigravityHooks } = await import('./install/hooks.js');
  const installers = { codex: updateCodexHooks, zcode: updateZCodeHooks, antigravity: updateAntigravityHooks };
  const selected = (Object.keys(installers) as (keyof typeof installers)[]).filter(provider => flags[provider]);
  if (selected.length > 1) throw new Error('Choose one hook provider per command.');
  const provider = selected[0];
  const hookPath = install
    ? [join(here, 'hook.js'), resolve(here, '../dist/hook.js')].find(path => existsSync(path))
    : undefined;
  if (install && !hookPath) throw new Error('AgentMast hook executable is missing. Run npm run build first.');
  const update = provider ? installers[provider] : updateClaudeHooks;
  console.log(update(Boolean(flags.project), hookPath));
  if (install && provider === 'codex') {
    console.log('Codex starts reporting sessions after you review and trust the AgentMast hooks.');
    console.log('In Codex Desktop, open Settings → Hooks directly if no review prompt appears.');
    console.log('In the Codex CLI, open a local session and enter /hooks.');
  }
  if (install && provider === 'zcode') console.log('Check Settings → Hooks in ZCode and review workspace hooks before starting a new session.');
  if (install && provider === 'antigravity') console.log('Start a new Antigravity conversation. Use /hooks in the CLI to check the installed hooks.');
}

function help() {
  console.log(`AgentMast v${VERSION}

Usage:
  agentmast demo [--scenario video] [--loop] [--speed 1] [--delay 1.5] [--port 7788] [--host 127.0.0.1|0.0.0.0] [--no-open]
  agentmast up   [--port 7788] [--approval-timeout 300] [--benchmark <dataset.json>] [--no-open]
  agentmast install-hooks [--codex|--zcode|--antigravity] [--project]
  agentmast uninstall-hooks [--codex|--zcode|--antigravity] [--project]
  agentmast telegram setup                       pair a private Telegram chat
  agentmast codex [args...]                      launch Codex through the approval bridge
  agentmast acp-proxy [-- agy acp ...]           proxy ACP through the approval bridge
  agentmast open                                  open an authorized dashboard
  agentmast operator-token revoke                 revoke the dashboard credential

Coming next: policy test, run -- <cmd>, bench
`);
}

const { cmd, flags, positional } = parseArgs(process.argv.slice(2));
const commands: Record<string, () => Promise<void> | void> = {
  up: () => cmdUp(flags),
  codex: () => cmdCodex(process.argv.slice(3)),
  'acp-proxy': async () => { process.exitCode = await (await import('./acp/proxy.js')).runAcpProxy(positional); },
  open: cmdOpen,
  demo: () => cmdDemo(flags),
  'install-hooks': () => cmdHooks(flags, true),
  'uninstall-hooks': () => cmdHooks(flags, false),
  'operator-token': async () => {
    if (positional.length !== 1 || positional[0] !== 'revoke') throw new Error('Expected operator-token revoke');
    const [{ OperatorCredentials }, { stateDir }] = await Promise.all([import('./codex/operator-credentials.js'), import('./local-state.js')]);
    const credentials = new OperatorCredentials(stateDir());
    credentials.revoke(); console.log('Operator credential revoked.');
  },
  telegram: async () => {
    if (positional[0] !== 'setup') return help();
    await (await import('./telegram/pairing.js')).setupTelegram();
  },
  hook: async () => (await import('./adapters/hook-transport.js')).runHook(positional),
  help,
  '--help': help,
  '-h': help,
  '--version': () => console.log(VERSION),
};

Promise.resolve((commands[cmd] ?? help)()).catch((err) => {
  if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    console.error(`Port already in use. Try --port ${Number(flags.port ?? 7788) + 1}`);
  } else console.error(err);
  process.exit(1);
});
