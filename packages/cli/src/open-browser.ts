import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const CHROME_MAC_EXECUTABLE = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export interface BrowserLaunch {
  command: string;
  args: string[];
}

function defaultMacHttpHandler(): string | undefined {
  try {
    const out = execFileSync('defaults', ['read', 'com.apple.LaunchServices/com.apple.launchservices.secure', 'LSHandlers'], {
      encoding: 'utf8',
      timeout: 500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = out.match(/LSHandlerRoleAll\s*=\s*"?([^";\n]+)"?;\s*LSHandlerURLScheme\s*=\s*https?;/);
    return match?.[1];
  } catch {
    return undefined;
  }
}

function hasRealMacChromeProcess(): boolean {
  try {
    const out = execFileSync('ps', ['-eo', 'command'], {
      encoding: 'utf8',
      timeout: 500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\n').some(line => line.includes(CHROME_MAC_EXECUTABLE) && !line.includes('--user-data-dir='));
  } catch {
    return false;
  }
}

export function resolveBrowserLaunch(
  url: string,
  options: {
    platform?: NodeJS.Platform;
    browser?: string;
    chromeExists?: boolean;
    defaultHandler?: string;
    realChromeRunning?: boolean;
  } = {},
): BrowserLaunch {
  const platform = options.platform ?? process.platform;
  const browser = options.browser?.trim();

  if (browser) {
    if (platform === 'darwin') {
      return browser.startsWith('/') ? { command: browser, args: [url] } : { command: 'open', args: ['-a', browser, url] };
    }
    if (platform === 'win32') return { command: 'cmd', args: ['/c', 'start', '', browser, url] };
    return { command: browser, args: [url] };
  }

  if (platform === 'darwin') {
    const chromeExists = options.chromeExists ?? existsSync(CHROME_MAC_EXECUTABLE);
    if (chromeExists) {
      const handler = options.defaultHandler ?? defaultMacHttpHandler();
      const realChromeRunning = options.realChromeRunning ?? hasRealMacChromeProcess();
      // Invoking the Chrome binary directly without --user-data-dir connects to the
      // user's original profile, avoiding LaunchServices routing into automation Chrome.
      if (handler === 'com.google.chrome' || (!handler && realChromeRunning)) {
        return { command: CHROME_MAC_EXECUTABLE, args: [url] };
      }
    }
    return { command: 'open', args: [url] };
  }

  if (platform === 'win32') return { command: 'cmd', args: ['/c', 'start', '', url] };
  return { command: 'xdg-open', args: [url] };
}

export function openBrowser(url: string, browser?: string) {
  const { command, args } = resolveBrowserLaunch(url, { browser: browser ?? process.env.AGENTMAST_BROWSER });
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => console.error('Could not open the dashboard browser.'));
    child.unref();
  } catch {
    /* headless environments: just print the URL */
  }
}
