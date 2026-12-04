import { expect, it } from 'vitest';
import { managedLayoutKey } from './managed-layout';

it('changes when a managed card moves between sections even if its ID is unchanged', () => {
  const active = managedLayoutKey({ active: [{ id: 'card' }], completed: [] });
  const completed = managedLayoutKey({ active: [], completed: [{ id: 'card' }] });
  expect(completed).not.toBe(active);
  expect(managedLayoutKey({ active: [], completed: [{ id: 'card' }] })).toBe(completed);
});
