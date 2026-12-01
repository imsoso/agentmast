import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAUDE_HOOKS, HOOK_MARKER } from '../adapters/claude-hooks.js';
import { CODEX_HOOKS } from '../adapters/codex-hooks.js';
import { updateClaudeHooks, updateCodexHooks } from './hooks.js';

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

describe('Claude Code settings', () => {
  it('backs up user settings, installs each event once and restores the original bytes', () => {
    const original = '{ "model":"sonnet", "hooks":{"Stop":[],"SessionStart":[{"hooks":[{"type":"command","command":"echo user-hook"}]}]} }\n';
    writeFileSync(settings, original);
    updateClaudeHooks(false, script);

    const installed = readFileSync(settings, 'utf8');
    expect(readFileSync(`${settings}.agentdeck-bak`, 'utf8')).toBe(original);
    const hooks = JSON.parse(installed).hooks;
    expect(Object.keys(hooks)).toHaveLength(7);
    expect(hooks.SessionStart[0].hooks[0].command).toBe('echo user-hook');
    for (const [event, { argument }] of Object.entries(CLAUDE_HOOKS)) {
      expect(hooks[event].at(-1).hooks).toEqual([
        { type: 'command', command: process.execPath, args: [script, argument, HOOK_MARKER], timeout: 2 },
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
