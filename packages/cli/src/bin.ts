import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Bus } from './daemon/bus.js';
import { startServer } from './daemon/server.js';
import { ScenarioPlayer } from './adapters/replay.js';
import { scenarios } from './scenarios/video.js';

const VERSION = '0.1.0';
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
    spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
  } catch {
    /* headless environments: just print the URL */
  }
}

const banner = (url: string, extra = '') =>
  console.log(`\n  ▣ AgentDeck v${VERSION}${extra}\n  ➜ ${url}\n`);

async function cmdUp(flags: Record<string, string | boolean>) {
  const port = Number(flags.port ?? 7788);
  const bus = new Bus({ mode: 'live', persist: true });
  const srv = await startServer({ bus, port, webDir: webDir() });
  banner(srv.url, ' — live mode');
  if (!flags['no-open']) openBrowser(srv.url);
}

async function cmdDemo(flags: Record<string, string | boolean>) {
  const port = Number(flags.port ?? 7788);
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
    webDir: webDir(),
    // start the timeline once a browser is watching, so recordings begin cleanly
    onFirstWebClient: () => setTimeout(() => player.start(), delayMs),
    onClientMessage: (msg) => {
      if (msg.type === 'demo_restart') player.start();
    },
  });
  banner(srv.url, ` — demo "${scenario.id}" (press R in the page to restart)`);
  if (!flags['no-open']) openBrowser(srv.url);
}

function help() {
  console.log(`AgentDeck v${VERSION}

Usage:
  agentdeck demo [--scenario video] [--loop] [--speed 1] [--delay 1.5] [--port 7788] [--no-open]
  agentdeck up   [--port 7788] [--no-open]          start the live daemon

Coming next: install-hooks, hook, run -- <cmd>, bench
`);
}

const { cmd, flags } = parseArgs(process.argv.slice(2));
const commands: Record<string, () => Promise<void> | void> = {
  up: () => cmdUp(flags),
  demo: () => cmdDemo(flags),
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
