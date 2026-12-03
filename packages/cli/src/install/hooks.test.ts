import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_HOOKS, HOOK_MARKER } from '../adapters/claude-hooks.js';
import { CODEX_HOOKS } from '../adapters/codex-hooks.js';
import { updateAntigravityHooks, updateClaudeHooks, updateCodexHooks, updateZCodeHooks } from './hooks.js';

let directory: string;
let settings: string;
const script = '/Applications/AgentDeck Local/hook.js';

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'agentdeck-hooks-'));
  settings = join(directory, 'settings.json');
  vi.stubEnv('CLAUDE_CONFIG_DIR', directory);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

describe('Codex project hooks', () => {
  it('merges lifecycle hooks at the Git root and uninstalls only AgentDeck handlers', () => {
    execFileSync('git', ['init', '-q', directory]);
    const nested = join(directory, 'src');
    mkdirSync(nested);
    vi.spyOn(process, 'cwd').mockReturnValue(nested);
    const config = join(directory, '.codex');
    mkdirSync(config);
    const file = join(config, 'hooks.json');
    const original = '{ "description": "My hooks", "hooks": { "Stop": [{"hooks": [{"type": "command", "command": "echo existing"}]}]} }\n';
    writeFileSync(file, original);

    updateCodexHooks(true, script);
    const installed = readFileSync(file, 'utf8');
    const hooks = JSON.parse(installed).hooks;
    expect(hooks.SessionStart[0].matcher).toBe('startup|resume|clear|fork');
    expect(hooks.Stop[0].hooks[0].command).toBe('echo existing');
    for (const [event, { argument }] of Object.entries(CODEX_HOOKS)) {
      const handler = hooks[event].at(-1).hooks[0];
      const mode = event === 'PermissionRequest' ? ' web-approval' : '';
      expect(handler.command).toContain(`'${script}' codex ${argument}${mode} ${HOOK_MARKER}`);
      expect(handler.timeout).toBe(event === 'PermissionRequest' ? 600 : 2);
    }
    expect(readFileSync(`${file}.agentdeck-bak`, 'utf8')).toBe(original);
    updateCodexHooks(true, script);
    expect(readFileSync(file, 'utf8')).toBe(installed);
    hooks.PermissionRequest[0].hooks[0].command = hooks.PermissionRequest[0].hooks[0].command.replace(' web-approval', '');
    hooks.PermissionRequest[0].hooks[0].timeout = 2;
    writeFileSync(file, JSON.stringify({ description: 'My hooks', hooks }));
    updateCodexHooks(true, script);
    expect(readFileSync(file, 'utf8')).toBe(installed);
    updateCodexHooks(true);
    expect(readFileSync(file, 'utf8')).toBe(original);
  });
});

describe('ZCode and Antigravity project hooks', () => {
  beforeEach(() => {
    execFileSync('git', ['init', '-q', directory]);
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
  });

  it('follows the existing ZCode workspace config and restores it byte for byte', () => {
    const path = join(directory, 'zcode.json');
    const original = '{ "hooks":{"enabled": false, "events":{"Stop":[]}}, "custom":true }\n';
    writeFileSync(path, original);
    updateZCodeHooks(true, script);
    const installed = readFileSync(path, 'utf8');
    const data = JSON.parse(installed);
    expect(data.custom).toBe(true);
    expect(data.hooks.enabled).toBe(false);
    expect(data.hooks.events.PermissionRequest[0].hooks[0]).toEqual({
      type: 'process', command: process.execPath,
      args: [script, 'zcode', 'permission-request', 'web-approval', HOOK_MARKER], timeoutMs: 600_000,
    });
    updateZCodeHooks(true, script);
    expect(readFileSync(path, 'utf8')).toBe(installed);
    updateZCodeHooks(true);
    expect(readFileSync(path, 'utf8')).toBe(original);
  });

  it('enables the fresh ZCode hook scope and removes the generated file on uninstall', () => {
    const path = join(directory, '.zcode', 'config.json');
    updateZCodeHooks(true, script);
    expect(JSON.parse(readFileSync(path, 'utf8')).hooks.enabled).toBe(true);
    updateZCodeHooks(true);
    expect(existsSync(path)).toBe(false);
  });

  it('uninstalls both ZCode project configurations after the preferred path appears', () => {
    const legacy = join(directory, 'zcode.json');
    const folder = join(directory, '.zcode');
    const preferred = join(folder, 'config.json');
    const legacyOriginal = '{ "custom":true }\n';
    const preferredOriginal = '{ "hooks":{"enabled":true,"events":{"Stop":[]}} }\n';
    writeFileSync(legacy, legacyOriginal);
    updateZCodeHooks(true, script);
    mkdirSync(folder);
    writeFileSync(preferred, preferredOriginal);
    updateZCodeHooks(true, script);

    updateZCodeHooks(true);
    expect(readFileSync(legacy, 'utf8')).toBe(legacyOriginal);
    expect(readFileSync(preferred, 'utf8')).toBe(preferredOriginal);
  });

  it('writes flat and grouped Antigravity hooks while preserving unrelated groups', () => {
    const folder = join(directory, '.agents');
    const path = join(folder, 'hooks.json');
    mkdirSync(folder);
    const original = '{ "other":{"Stop":[{"command":"echo existing"}]} }\n';
    writeFileSync(path, original);
    updateAntigravityHooks(true, script);
    const installed = JSON.parse(readFileSync(path, 'utf8'));
    expect(installed.other.Stop[0].command).toBe('echo existing');
    expect(installed.agentdeck.SessionStart[0].command).toContain(' antigravity session-start ');
    expect(installed.agentdeck.PreToolUse[0].hooks[0].command).toContain(' antigravity pre-tool ');
    updateAntigravityHooks(true);
    expect(readFileSync(path, 'utf8')).toBe(original);
  });

  it('launches PowerShell from cmd.exe, passes UTF-8 stdin and replaces legacy Windows hooks', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const execPath = Object.getOwnPropertyDescriptor(process, 'execPath')!;
    const node = String.raw`C:\Program Files\nodejs\node.exe`;
    const hook = String.raw`C:\Agent Deck's 100%\hook.js`;
    const folder = join(directory, '.agents');
    const path = join(folder, 'hooks.json');
    mkdirSync(folder);
    writeFileSync(path, JSON.stringify({ agentdeck: { SessionStart: [{
      type: 'command', command: `& '${node}' '${hook}' antigravity session-start ${HOOK_MARKER}`,
    }] } }));
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    Object.defineProperty(process, 'execPath', { ...execPath, value: node });
    try {
      updateAntigravityHooks(true, hook);
      const installed = readFileSync(path, 'utf8');
      const handlers = JSON.parse(installed).agentdeck.SessionStart;
      expect(handlers).toHaveLength(1);
      const prefix = String.raw`"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -EncodedCommand `;
      expect(handlers[0].command.startsWith(prefix)).toBe(true);
      expect(handlers[0].command.slice(prefix.length)).toMatch(/^[A-Za-z0-9+/]+=*$/);
      const decoded = Buffer.from(handlers[0].command.slice(prefix.length), 'base64').toString('utf16le');
      expect(decoded).toContain(`[Console]::In.ReadToEnd() | & '${node}' '${hook.replaceAll("'", "''")}' antigravity session-start ${HOOK_MARKER}; exit $LASTEXITCODE`);
      updateAntigravityHooks(true, hook);
      expect(readFileSync(path, 'utf8')).toBe(installed);
      updateAntigravityHooks(true);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({});
    } finally {
      Object.defineProperty(process, 'platform', platform);
      Object.defineProperty(process, 'execPath', execPath);
    }
  });

  it.runIf(process.platform === 'win32')('executes an installed Antigravity command through cmd.exe', () => {
    const folder = join(directory, "Agent Deck's 100%");
    const hook = join(folder, 'hook.js');
    mkdirSync(folder);
    writeFileSync(hook, 'process.stdin.pipe(process.stdout);\n');
    updateAntigravityHooks(true, hook);
    const command = JSON.parse(readFileSync(join(directory, '.agents', 'hooks.json'), 'utf8')).agentdeck.SessionStart[0].command;
    const payload = { title: '中文' };
    const output = execSync(command, { input: JSON.stringify(payload), encoding: 'utf8', timeout: 10_000 });
    expect(JSON.parse(output)).toEqual(payload);
  });
});

describe('Claude Code settings', () => {
  it('backs up user settings, installs each event once and restores the original bytes', () => {
    const original = '{ "model":"sonnet", "hooks":{"Stop":[],"SessionStart":[{"hooks":[{"type":"command","command":"echo user-hook"}]}]} }\n';
    writeFileSync(settings, original);
    updateClaudeHooks(false, script);

    const installed = readFileSync(settings, 'utf8');
    expect(readFileSync(`${settings}.agentdeck-bak`, 'utf8')).toBe(original);
    const hooks = JSON.parse(installed).hooks;
    expect(Object.keys(hooks)).toHaveLength(Object.keys(CLAUDE_HOOKS).length);
    expect(hooks.SessionStart[0].hooks[0].command).toBe('echo user-hook');
    for (const [event, { argument }] of Object.entries(CLAUDE_HOOKS)) {
      expect(hooks[event].at(-1).hooks).toEqual([
        { type: 'command', command: process.execPath, args: [script, argument, HOOK_MARKER], timeout: event === 'PreToolUse' || event === 'PermissionRequest' ? 600 : 2 },
      ]);
    }
    updateClaudeHooks(false, script);
    expect(readFileSync(settings, 'utf8')).toBe(installed);

    updateClaudeHooks(false);
    expect(readFileSync(settings, 'utf8')).toBe(original);
  });

  it('keeps settings and user hook entries added after installation', () => {
    updateClaudeHooks(false, script);
    const edited = JSON.parse(readFileSync(settings, 'utf8'));
    edited.theme = 'dark';
    const userHook = { type: 'command', command: 'echo user-hook' };
    edited.hooks.Stop[0].hooks.push(userHook);
    writeFileSync(settings, JSON.stringify(edited));

    updateClaudeHooks(false);
    expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ theme: 'dark', hooks: { Stop: [{ hooks: [userHook] }] } });
  });

  it('removes settings it created and leaves invalid settings alone', () => {
    updateClaudeHooks(false, script);
    updateClaudeHooks(false);
    expect(existsSync(settings)).toBe(false);

    writeFileSync(settings, 'unfinished json');
    expect(() => updateClaudeHooks(false, script)).toThrow('contains invalid JSON');
    expect(readFileSync(settings, 'utf8')).toBe('unfinished json');
  });
});
