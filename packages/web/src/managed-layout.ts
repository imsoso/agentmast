/** A session may keep its ID while React moves its card to another section. */
export function managedLayoutKey(groups: Record<string, readonly { id: string }[]>): string {
  return JSON.stringify(Object.entries(groups).map(([section, items]) => [section, items.map(session => session.id)]));
}
