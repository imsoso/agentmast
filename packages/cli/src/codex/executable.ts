import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, resolve } from 'node:path';

/** Honor the caller's PATH first, then use an available local Codex app binary. */
export function codexExecutable(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'codex';
  const candidates = (env.PATH ?? '').split(delimiter).map(directory => resolve(directory || '.', 'codex'));
  if (env.CODEX_APP_RUNTIME_CLI_PATH && isAbsolute(env.CODEX_APP_RUNTIME_CLI_PATH)) candidates.push(env.CODEX_APP_RUNTIME_CLI_PATH);
  if (platform === 'darwin') candidates.push('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch { /* try the next executable */ }
  }
  return 'codex';
}
