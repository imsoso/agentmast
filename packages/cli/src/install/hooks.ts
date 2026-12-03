import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CLAUDE_HOOKS, HOOK_MARKER } from '../adapters/claude-hooks.js';
import { CODEX_HOOKS } from '../adapters/codex-hooks.js';
import { ANTIGRAVITY_HOOKS } from '../adapters/antigravity-hooks.js';
import { ZCODE_HOOKS } from '../adapters/zcode-hooks.js';
import { CODEX_PERMISSION_HOOK_TIMEOUT_SEC } from '../approval-limits.js';
import { writeAtomically } from '../local-state.js';

type JsonObject = Record<string, unknown>;
const adapters = { 'claude-code': CLAUDE_HOOKS, codex: CODEX_HOOKS, antigravity: ANTIGRAVITY_HOOKS, zcode: ZCODE_HOOKS };
type HookSource = keyof typeof adapters;
const POWERSHELL_HOOK = String.raw`"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -EncodedCommand `;
const POWERSHELL_EXIT = '; exit $LASTEXITCODE';

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOptional(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}

function parseSettings(contents: Buffer, path: string): JsonObject {
  let data: unknown;
  try {
    data = JSON.parse(contents.toString('utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${path} contains invalid JSON`);
  }
  if (!isObject(data) || (Object.hasOwn(data, 'hooks') && !isObject(data.hooks))) {
    throw new Error(`${path} must contain a settings object and an object-valued hooks field`);
  }
  return data;
}

function isManaged(handler: unknown, argument: string, source: HookSource): boolean {
  if (!isObject(handler)) return false;
  if (source === 'codex' || source === 'antigravity') {
    if (handler.type !== 'command' || typeof handler.command !== 'string') return false;
    const command = handler.command;
    if (source === 'antigravity' && command.startsWith(POWERSHELL_HOOK)) {
      const script = Buffer.from(command.slice(POWERSHELL_HOOK.length), 'base64').toString('utf16le');
      return script.endsWith(` antigravity ${argument} ${HOOK_MARKER}${POWERSHELL_EXIT}`);
    }
    return command.endsWith(` ${source} ${argument} ${HOOK_MARKER}`)
      || command.endsWith(` ${source} ${argument} web-approval ${HOOK_MARKER}`);
  }
  if (handler.type !== (source === 'zcode' ? 'process' : 'command')) return false;
  if (!Array.isArray(handler.args)) return false;
  if (source === 'zcode') {
    const [script, runner, event, ...rest] = handler.args;
    return typeof script === 'string' && /[/\\]hook\.js$/.test(script) && runner === source && event === argument && rest.at(-1) === HOOK_MARKER;
  }
  const [script, event, marker] = handler.args;
  return typeof script === 'string' && /[/\\]hook\.js$/.test(script) && event === argument && marker === HOOK_MARKER;
}

function flatHandler(source: HookSource, event: string): boolean {
  return source === 'antigravity' && event !== 'PreToolUse' && event !== 'PostToolUse';
}

function buildGroup(source: HookSource, event: string, argument: string, hookPath: string): JsonObject {
  if (source === 'claude-code') {
    return { hooks: [{ type: 'command', command: process.execPath, args: [hookPath, argument, HOOK_MARKER], timeout: event === 'PreToolUse' || event === 'PermissionRequest' ? CODEX_PERMISSION_HOOK_TIMEOUT_SEC : 2 }] };
  }
  const webApproval = source !== 'antigravity' && event === 'PermissionRequest';
  if (source === 'zcode') {
    return { hooks: [{
      type: 'process', command: process.execPath,
      args: [hookPath, source, argument, ...(webApproval ? ['web-approval'] : []), HOOK_MARKER],
      timeoutMs: webApproval ? CODEX_PERMISSION_HOOK_TIMEOUT_SEC * 1000 : 2000,
    }] };
  }
  const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
  const suffix = `${source} ${argument}${webApproval ? ' web-approval' : ''} ${HOOK_MARKER}`;
  const handler: JsonObject = {
    type: 'command',
    command: `${quote(process.execPath)} ${quote(hookPath)} ${suffix}`,
    timeout: webApproval ? CODEX_PERMISSION_HOOK_TIMEOUT_SEC : 2,
  };
  if (process.platform === 'win32') {
    const quoteWindows = (path: string) => "'" + path.replaceAll("'", "''") + "'";
    const command = `& ${quoteWindows(process.execPath)} ${quoteWindows(hookPath)} ${suffix}`;
    if (source === 'codex') handler.commandWindows = command;
    else {
      // Antigravity launches commands with cmd.exe. Encode the PowerShell script
      // so cmd.exe cannot expand path characters, and pipe the hook's UTF-8 stdin.
      const encoding = '$utf8 = [System.Text.UTF8Encoding]::new($false); [Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; $OutputEncoding = $utf8; ';
      const pipeline = `${encoding}[Console]::In.ReadToEnd() | ${command}${POWERSHELL_EXIT}`;
      handler.command = POWERSHELL_HOOK + Buffer.from(pipeline, 'utf16le').toString('base64');
    }
  }
  if (flatHandler(source, event)) return handler;
  return {
    ...(source === 'codex' && event === 'SessionStart' ? { matcher: 'startup|resume|clear|fork' } : {}),
    hooks: [handler],
  };
}

function editHooks(source: HookSource, settings: JsonObject, hookPath?: string, original?: JsonObject) {
  const key = source === 'antigravity' ? 'agentdeck' : 'hooks';
  const currentScope = settings[key];
  if (currentScope !== undefined && !isObject(currentScope)) throw new Error(`${key} must be an object`);
  const originalScope = isObject(original?.[key]) ? original[key] as JsonObject : undefined;
  const currentEvents = source === 'zcode' ? currentScope?.events : currentScope;
  if (currentEvents !== undefined && !isObject(currentEvents)) throw new Error('hooks.events must be an object');
  const originalEvents = source === 'zcode' ? originalScope?.events : originalScope;
  const hooks = { ...currentEvents };
  let hadManaged = false;

  for (const [event, { argument }] of Object.entries(adapters[source])) {
    const current = hooks[event];
    if (current !== undefined && !Array.isArray(current)) throw new Error(`hooks.${event} must be an array`);
    let removed = false;
    const groups = (current ?? []).flatMap(group => {
      if (flatHandler(source, event)) {
        if (!isManaged(group, argument, source)) return [group];
        removed = true;
        return [];
      }
      if (!isObject(group) || !Array.isArray(group.hooks)) return [group];
      const handlers = group.hooks.filter(handler => !isManaged(handler, argument, source));
      if (handlers.length === group.hooks.length) return [group];
      removed = true;
      return handlers.length ? [{ ...group, hooks: handlers }] : [];
    });
    hadManaged ||= removed;
    if (hookPath) {
      groups.push(buildGroup(source, event, argument, hookPath));
      hooks[event] = groups;
    } else if (removed) {
      if (groups.length || (isObject(originalEvents) && Array.isArray(originalEvents[event]))) hooks[event] = groups;
      else delete hooks[event];
    }
  }

  const next = { ...settings };
  if (source === 'zcode') {
    const scope = { ...currentScope };
    const hasEvents = Object.keys(hooks).length > 0;
    if (hasEvents || isObject(originalEvents)) scope.events = hooks;
    else delete scope.events;
    if (hookPath && scope.enabled === undefined && !Object.keys(currentEvents ?? {}).length) scope.enabled = true;
    if (!hookPath && !hasEvents && originalScope?.enabled === undefined && scope.enabled === true) delete scope.enabled;
    if (Object.keys(scope).length || originalScope) next[key] = scope;
    else delete next[key];
  } else if (Object.keys(hooks).length || originalScope || (!hadManaged && Object.hasOwn(settings, key))) next[key] = hooks;
  else delete next[key];
  return { next, hadManaged };
}

export function updateClaudeHooks(project: boolean, hookPath?: string): string {
  const directory = project
    ? join(process.cwd(), '.claude')
    : resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
  return updateHooks('claude-code', join(directory, 'settings.json'), hookPath);
}

function projectRoot(): string {
  const cwd = process.cwd();
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\r?\n$/, '') || cwd;
  } catch {
    return cwd;
  }
}

export function updateCodexHooks(project: boolean, hookPath?: string): string {
  const directory = project ? join(projectRoot(), '.codex') : resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
  return updateHooks('codex', join(directory, 'hooks.json'), hookPath);
}

export function updateZCodeHooks(project: boolean, hookPath?: string): string {
  if (!project) return updateHooks('zcode', join(homedir(), '.zcode', 'cli', 'config.json'), hookPath);
  const root = projectRoot();
  const config = join(root, '.zcode', 'config.json');
  const alternative = join(root, 'zcode.json');
  if (hookPath) return updateHooks('zcode', existsSync(config) || !existsSync(alternative) ? config : alternative, hookPath);

  const messages: string[] = [];
  const errors: unknown[] = [];
  for (const path of [config, alternative]) {
    try { messages.push(updateHooks('zcode', path)); }
    catch (error) { errors.push(error); }
  }
  if (errors.length) throw new Error([...messages, ...errors.map(error => error instanceof Error ? error.message : String(error))].join('\n'));
  return messages.join('\n');
}

export function updateAntigravityHooks(project: boolean, hookPath?: string): string {
  const directory = project ? join(projectRoot(), '.agents') : join(homedir(), '.gemini', 'config');
  return updateHooks('antigravity', join(directory, 'hooks.json'), hookPath);
}

function updateHooks(source: HookSource, settingsPath: string, hookPath?: string): string {
  const backupPath = `${settingsPath}.agentdeck-bak`;
  const before = readOptional(settingsPath);
  const settings = before ? parseSettings(before, settingsPath) : {};
  const target = before ? realpathSync(settingsPath) : settingsPath;
  const backup = hookPath ? undefined : readOptional(backupPath);
  // A null backup records that installation created a new settings file.
  const original = backup && backup.toString('utf8') !== 'null\n' ? parseSettings(backup, backupPath) : undefined;
  const { next, hadManaged } = editHooks(source, settings, hookPath, original);

  if ((!hookPath && !hadManaged) || isDeepStrictEqual(settings, next)) {
    return hookPath ? `AgentMast hooks are already installed in ${settingsPath}` : `No AgentMast hooks found in ${settingsPath}`;
  }
  if (hookPath && !hadManaged) {
    mkdirSync(dirname(settingsPath), { recursive: true, mode: 0o700 });
    writeAtomically(backupPath, before ?? 'null\n');
  }
  const latest = readOptional(settingsPath);
  if (!isDeepStrictEqual(before, latest)) {
    throw new Error(`${settingsPath} changed during the update. Run the command again.`);
  }
  if (!hookPath && backup && !original && !Object.keys(next).length) {
    unlinkSync(target);
  } else {
    const contents = original && isDeepStrictEqual(original, next) ? backup! : `${JSON.stringify(next, null, 2)}\n`;
    writeAtomically(target, contents, before ? statSync(target).mode & 0o777 : 0o600);
  }
  return hookPath ? `Installed AgentMast hooks in ${settingsPath}` : `Removed AgentMast hooks from ${settingsPath}`;
}
