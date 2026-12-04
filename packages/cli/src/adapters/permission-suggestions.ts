import { createHash } from 'node:crypto';

/** Only offer bounded, fully visible updates whose complete shape is understood. */
export function permissionSuggestions(value: unknown): Array<{ id: string; display: string }> {
  if (!Array.isArray(value) || value.length > 8) return [];
  const results: Array<{ id: string; display: string }> = [];
  for (const update of value) {
    if (!update || typeof update !== 'object' || Array.isArray(update)) continue;
    const item = update as Record<string, unknown>;
    if (!['session', 'localSettings', 'projectSettings', 'userSettings'].includes(String(item.destination))) continue;
    const safeText = (text: unknown, max: number) => typeof text === 'string' && !!text && text.length <= max && !/[\p{Cc}\p{Cf}]/u.test(text);
    let valid = false;
    if (['addRules', 'replaceRules', 'removeRules'].includes(String(item.type))) {
      valid = ['allow', 'deny', 'ask'].includes(String(item.behavior))
        && Object.keys(item).every(key => ['type', 'behavior', 'destination', 'rules'].includes(key))
        && Array.isArray(item.rules) && item.rules.length > 0 && item.rules.length <= 5 && item.rules.every(rule => {
          if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return false;
          const entry = rule as Record<string, unknown>;
          return Object.keys(entry).every(key => key === 'toolName' || key === 'ruleContent') && safeText(entry.toolName, 128)
            && (entry.ruleContent === undefined || safeText(entry.ruleContent, 512));
        });
    } else if (item.type === 'setMode') {
      valid = Object.keys(item).every(key => ['type', 'destination', 'mode'].includes(key))
        && ['default', 'auto', 'acceptEdits', 'dontAsk', 'bypassPermissions', 'plan', 'manual'].includes(String(item.mode));
    } else if (item.type === 'addDirectories' || item.type === 'removeDirectories') {
      valid = Object.keys(item).every(key => ['type', 'destination', 'directories'].includes(key))
        && Array.isArray(item.directories) && item.directories.length > 0 && item.directories.length <= 5
        && item.directories.every(path => safeText(path, 512));
    }
    if (!valid) continue;
    const display = JSON.stringify(update);
    if (Buffer.byteLength(display) > 1500) continue;
    const id = createHash('sha256').update(display).digest('hex');
    if (!results.some(result => result.id === id)) results.push({ id, display });
  }
  return results;
}
