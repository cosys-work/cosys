import { it, expect } from 'vitest';

import { memoryStore, type Store } from '../src/index.ts';
import { storeLaws } from '../src/testing.ts';

it('memory keeps the store laws', () => storeLaws(async () => memoryStore(), { runs: 100 }));

it('the laws catch a store that breaks one', async () => {
  const broken: Record<string, (s: Store) => Store> = {
    'drops a repeat batch': (s) => ({ ...s, append: async (rs) => s.append(rs.slice(0, 2)) }),
    'forgets a filter': (s) => ({ ...s, scan: async ({ targets: _t, ...rest }) => s.scan(rest) }),
    'overwrites in silence': (s) => ({ ...s, append: (rs) => s.append(rs).catch(() => undefined) }),
  };
  for (const [name, wrap] of Object.entries(broken))
    await expect(
      storeLaws(async () => wrap(memoryStore())),
      name,
    ).rejects.toThrow(/store law failed/);
});
