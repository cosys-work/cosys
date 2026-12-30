import { readFileSync } from 'node:fs';

import { bytesToHex } from '@cosys/crypto';
import { gen, mulberry32 } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import {
  differenceOfLargeSets,
  LargeSet,
  orderOfLargeSets,
  type LargeSetSource,
} from '../../src/kernel/large-sets.ts';
import { orderOf } from '../../src/kernel/order.ts';

const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from }, (_, i) => `r${from + i}`);

/** Counts what crosses between the devices, as JSON with the filters in base64 would. */
const weighed = (source: LargeSetSource) => {
  const seen = { bytes: 0, calls: 0, filters: 0 };
  const cost = <T>(x: T): T => {
    seen.bytes += JSON.stringify(x, (_, v: unknown) =>
      v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v,
    ).length;
    return x;
  };
  const asked: LargeSetSource = {
    head: async () => {
      seen.calls++;
      return cost(await source.head());
    },
    unknownTo: async (filter) => {
      seen.calls++;
      seen.filters++;
      return cost(await source.unknownTo(cost(filter)));
    },
    ranges: async (x) => {
      seen.calls++;
      return cost(await source.ranges(cost(x)));
    },
    idsUnder: async (x) => {
      seen.calls++;
      return cost(await source.idsUnder(cost(x)));
    },
  };
  return { seen, asked };
};

describe('large sets', () => {
  it('answer as the crate does', async () => {
    const text = readFileSync(new URL('../../vectors/large-sets.json', import.meta.url), 'utf8');
    const all = JSON.parse(text) as { ids: string[]; beginnings: string[] } & Record<
      string,
      unknown
    >;
    const set = LargeSet.of(all.ids);
    expect(await set.head()).toEqual(all['head']);
    expect(bytesToHex((await set.unknownTo(Uint8Array.of(0))).filter)).toBe(all['filter']);
    expect(await set.ranges(all.beginnings)).toEqual(all['ranges']);
    expect(await set.idsUnder(['3'])).toEqual([all['under3']]);
    await expect(set.idsUnder([''])).rejects.toThrow(/at most 32/);
  });

  it('agree with a plain comparison, whatever is in them', async () => {
    let filters = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const r = mulberry32(seed);
      const size = gen.pick([0, 3, 40, 600, 1500])(r);
      const shared = ids(0, size);
      const extra = (from: number): string[] => ids(from, from + gen.pick([0, 0, 1, 30, 700])(r));
      const [a, b] = [
        new Set([...shared, ...extra(10_000)]),
        new Set([...shared, ...extra(20_000)]),
      ];
      const [mine, theirs] = [LargeSet.of(a), LargeSet.of(b)];
      const { asked, seen } = weighed(theirs);
      expect([seed, await orderOfLargeSets(mine, theirs)]).toEqual([seed, orderOf(a, b)]);
      expect(await differenceOfLargeSets(mine, asked)).toEqual({
        mine: [...a].filter((x) => !b.has(x)).sort(),
        theirs: [...b].filter((x) => !a.has(x)).sort(),
      });
      filters += seen.filters;
    }
    expect(filters).toBeGreaterThan(20);
  }, 60_000);

  it('cost what differs, and not what they hold', async () => {
    const all = ids(0, 50_000);
    const mine = LargeSet.of([...all, 'only mine']);
    const same = weighed(LargeSet.of([...all, 'only mine']));
    expect(await orderOfLargeSets(mine, same.asked)).toBe('same');
    expect([same.seen.calls, same.seen.bytes < 200]).toEqual([1, true]);

    const few = weighed(LargeSet.of(all));
    expect(await differenceOfLargeSets(mine, few.asked)).toEqual({
      mine: ['only mine'],
      theirs: [],
    });
    expect(few.seen).toMatchObject({ filters: 0 });
    expect(few.seen.bytes).toBeLessThan(50_000);

    const some = weighed(LargeSet.of(ids(0, 49_900)));
    expect((await differenceOfLargeSets(LargeSet.of(all), some.asked)).mine).toHaveLength(100);
    // The set itself would be about 400,000 here, and its ids are far shorter than real ones.
    expect(some.seen.bytes).toBeLessThan(250_000);

    // Half of each is new to the other, so the filters settle nearly all of it at once.
    const half = weighed(LargeSet.of(ids(25_000, 75_000)));
    const { mine: gone, theirs: come } = await differenceOfLargeSets(LargeSet.of(all), half.asked);
    expect([gone.length, come.length, half.seen.filters]).toEqual([25_000, 25_000, 1]);

    // Known to be apart after the filters: the ranges are not split.
    const apart = weighed(LargeSet.of(ids(25_000, 75_000)));
    expect(await orderOfLargeSets(LargeSet.of(all), apart.asked)).toBe('apart');
    expect(apart.seen.calls).toBe(3);
  }, 60_000);

  it('put right a filter that is wrong about every id', async () => {
    const [a, b] = [LargeSet.of(ids(0, 2000)), LargeSet.of(ids(1000, 3000))];
    const liar: LargeSetSource = {
      head: () => b.head(),
      ranges: (x) => b.ranges(x),
      idsUnder: (x) => b.idsUnder(x),
      // It says it knows all of them, and names one that both have.
      unknownTo: async () => ({ ids: ['r1500'], filter: Uint8Array.of(255) }),
    };
    expect(await differenceOfLargeSets(a, liar)).toEqual(await differenceOfLargeSets(a, b));
    const other: LargeSetSource = {
      ...liar,
      // It says it knows none, though it has half of them.
      unknownTo: async () => ({ ids: ['never'], filter: Uint8Array.of(0) }),
    };
    expect(await differenceOfLargeSets(a, other)).toEqual(await differenceOfLargeSets(a, b));
  });

  it('do not go on for ever with a source that makes up its answers', async () => {
    const mine = LargeSet.of(ids(0, 1000));
    const source: LargeSetSource = {
      head: async () => ({ size: 1000, digest: 'x' }),
      unknownTo: async () => ({ ids: [], filter: Uint8Array.of(255) }),
      ranges: async (x) => x.map(() => ({ count: 100, digest: 'x' })),
      idsUnder: async (x) => x.map(() => []),
    };
    await expect(differenceOfLargeSets(mine, source)).rejects.toThrow(/more than the set does/);
    await expect(mine.ranges(['not hex'])).rejects.toThrow(/beginnings of hashes/);
    await expect(mine.unknownTo(new Uint8Array(0))).rejects.toThrow(/at least one byte/);
  });
});
