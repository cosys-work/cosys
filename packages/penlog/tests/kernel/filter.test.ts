import { mulberry32 } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine, type Engine } from '../../src/kernel/engine.ts';
import { cluesOf, filterOf, mayMatch } from '../../src/kernel/filter.ts';
import { Log } from '../../src/kernel/log.ts';

const door = (): null => null;
const rec = (id: string, body: unknown) =>
  ({ id, concept: 'c@1', author: 'a', stamp: 0, entity: 'e', refs: [], body }) as const;

describe('what a tile may hold', () => {
  it('never rules out a value that is there, and rules out nearly all that are not', () => {
    const r = mulberry32(2);
    const bodies = Array.from({ length: 1000 }, (_, i) => ({
      n: i,
      at: { place: `x${Math.floor(r() * 1e6)}`, yes: r() < 0.5, none: null },
      tags: [`t${i}`, 1.5, [2], { k: 1 }],
      zero: -0,
      'odd.key': 1,
      v: Array.from({ length: 200 }, (_, j) => j),
    }));
    const filter = filterOf(bodies);
    expect(filter.length).toBeLessThan(6000);
    for (const b of bodies) expect(mayMatch(filter, cluesOf(b))).toBe(true);
    expect(mayMatch(filter, cluesOf({ zero: 0 }))).toBe(true);
    // Not noted, and so not ruled out: an odd key, and an item of a long list.
    expect(mayMatch(filter, cluesOf({ 'odd.key': 2 }))).toBe(true);
    expect(mayMatch(filter, cluesOf({ v: [5000] }))).toBe(true);
    let wrong = 0;
    for (let i = 0; i < 5000; i++)
      if (mayMatch(filter, cluesOf({ at: { place: `y${i}` } }))) wrong++;
    expect(wrong / 5000).toBeLessThan(0.03);
    // A text is no number, and an item is no value.
    expect(mayMatch(filter, cluesOf({ n: '7' }))).toBe(false);
    expect(mayMatch(filter, cluesOf({ tags: 't7' }))).toBe(false);
    expect(mayMatch(filterOf([]), cluesOf({ n: 1 }))).toBe(false);
  });

  it('spares a log the tiles that cannot match, and reads those written before there were filters', async () => {
    const inner = memoryEngine();
    const read: string[] = [];
    const engine: Engine = { ...inner, read: (keys) => (read.push(...keys), inner.read(keys)) };
    const old = new Log({ engine, door, filters: false });
    await old.append([rec('old', { n: 'x3' })]);
    const log = new Log({ engine, door });
    for (let i = 0; i < 10; i++) await log.append([rec(`r${i}`, { n: `x${i}` })]);
    const cold = new Log({ engine, door });
    read.length = 0;
    const parts = await cold.parts(['c@1'], {}, cluesOf({ n: 'x3' }));
    const ids = parts.flatMap(({ tile, rows }) => rows.map((at) => tile.ids[at]));
    expect(ids).toEqual(expect.arrayContaining(['old', 'r3']));
    expect(read.filter((k) => k.startsWith('t/')).length).toBeLessThan(5);
    expect(await cold.parts(['c@1'])).toHaveLength(11);
    // Packed into one tile, they have one filter.
    await log.cut('c@1');
    read.length = 0;
    expect(await new Log({ engine, door }).parts(['c@1'], {}, cluesOf({ n: 'none' }))).toEqual([]);
    expect(read.filter((k) => k.startsWith('t/'))).toEqual([]);
  });
});
