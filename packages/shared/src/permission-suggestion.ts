/** Describe a validated native permission update while keeping its raw JSON visible. */
export function describePermissionSuggestion(display: string): string {
  try {
    const update = JSON.parse(display) as { type?: string; destination?: string };
    const action: Record<string, string> = { addRules:'Add permission rules', replaceRules:'Replace permission rules', removeRules:'Remove permission rules', setMode:'Change permission mode', addDirectories:'Add allowed directories', removeDirectories:'Remove allowed directories' };
    const destination: Record<string, string> = { session:'current session only', localSettings:'persist in local project settings', projectSettings:'persist in project settings', userSettings:'persist in user settings' };
    return `${action[update.type ?? ''] ?? 'Permission update'} · ${destination[update.destination ?? ''] ?? 'unknown destination'}`;
  } catch { return 'Permission update · unknown destination'; }
}
