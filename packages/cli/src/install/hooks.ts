import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CLAUDE_HOOKS, HOOK_MARKER } from '../adapters/claude-hooks.js';
import { CODEX_HOOKS } from '../adapters/codex-hooks.js';
import { CODEX_PERMISSION_HOOK_TIMEOUT_SEC } from '../approval-limits.js';
import { writeAtomically } from '../local-state.js';

type JsonObject = Record<string, unknown>;
type HookSource = 'claude-code' | 'codex';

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
  if (!isObject(handler) || handler.type !== 'command') return false;
  if (source === 'codex') {
    return typeof handler.command === 'string' && (
      handler.command.endsWith(` codex ${argument} ${HOOK_MARKER}`)
      || handler.command.endsWith(` codex ${argument} web-approval ${HOOK_MARKER}`)
    );
  }
  if (!Array.isArray(handler.args)) return false;
  const [script, event, marker] = handler.args;
  return typeof script === 'string' && /[/\\]hook\.js$/.test(script) && event === argument && marker === HOOK_MARKER;
}

function buildGroup(source: HookSource, event: string, argument: string, hookPath: string): JsonObject {
  if (source === 'claude-code') {
    return { hooks: [{ type: 'command', command: process.execPath, args: [hookPath, argument, HOOK_MARKER], timeout: 2 }] };
  }
  const quote = (path: string) => "'" + path.replaceAll("'", "'\\''") + "'";
  const webApproval = event === 'PermissionRequest';
  const suffix = `codex ${argument}${webApproval ? ' web-approval' : ''} ${HOOK_MARKER}`;
  const handler: JsonObject = {
    type: 'command',
    command: `${quote(process.execPath)} ${quote(hookPath)} ${suffix}`,
    timeout: webApproval ? CODEX_PERMISSION_HOOK_TIMEOUT_SEC : 2,
  };
  if (process.platform === 'win32') {
    const quoteWindows = (path: string) => "'" + path.replaceAll("'", "''") + "'";
    handler.commandWindows = `& ${quoteWindows(process.execPath)} ${quoteWindows(hookPath)} ${suffix}`;
  }
  return {
    ...(event === 'SessionStart' ? { matcher: 'startup|resume|clear|fork' } : {}),
    hooks: [handler],
  };
}

function editHooks(source: HookSource, settings: JsonObject, hookPath?: string, original?: JsonObject) {
  const hooks = { ...(settings.hooks as JsonObject | undefined) };
  const originalHooks = original?.hooks as JsonObject | undefined;
  let hadManaged = false;

  for (const [event, { argument }] of Object.entries(source === 'codex' ? CODEX_HOOKS : CLAUDE_HOOKS)) {
    const current = hooks[event];
    if (current !== undefined && !Array.isArray(current)) throw new Error(`hooks.${event} must be an array`);
    let removed = false;
    const groups = (current ?? []).flatMap(group => {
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
      if (groups.length || Array.isArray(originalHooks?.[event])) hooks[event] = groups;
      else delete hooks[event];
    }
  }

  const next = { ...settings };
  if (Object.keys(hooks).length || originalHooks || (!hadManaged && Object.hasOwn(settings, 'hooks'))) next.hooks = hooks;
  else delete next.hooks;
  return { next, hadManaged };
}

export function updateClaudeHooks(project: boolean, hookPath?: string): string {
  const directory = project
    ? join(process.cwd(), '.claude')
    : resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
  return updateHooks('claude-code', join(directory, 'settings.json'), hookPath);
}

export function updateCodexHooks(project: boolean, hookPath?: string): string {
  let directory = resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
  if (project) {
    let root = process.cwd();
    try {
      root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() || root;
    } catch {
      // Outside a Git repo the working directory is the project root.
    }
    directory = join(root, '.codex');
  }
  return updateHooks('codex', join(directory, 'hooks.json'), hookPath);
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
    return hookPath ? `AgentDeck hooks are already installed in ${settingsPath}` : `No AgentDeck hooks found in ${settingsPath}`;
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
  return hookPath ? `Installed AgentDeck hooks in ${settingsPath}` : `Removed AgentDeck hooks from ${settingsPath}`;
}
