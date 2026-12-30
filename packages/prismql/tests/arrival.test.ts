/** The current versions are everything seen, less everything superseded, in whatever order records arrive. */
import { versioned, type Rec } from '@cosys/meta';
import { expect, it } from 'vitest';

import { hash } from './fixture.test-util.ts';
import { clientOf, defineSchema, Engine, memoryStore } from '../src/index.ts';

const schema = defineSchema({
  plan: {
    concept: {
      name: 'plan',
      version: 1,
      metatype: 'organisational',
      archetype: versioned('categorical'),
    },
    fields: { goal: { type: 'string' } },
  },
});
const rec = (id: string, stamp: number, ...old: string[]): Rec => ({
  ...{ id, concept: 'plan@1', author: 'ana', stamp, entity: 'e', body: { goal: id } },
  refs: old.map((target) => ({ role: 'supersedes', target })),
});
const orders = <T>(xs: readonly T[]): T[][] =>
  xs.length === 0
    ? [[]]
    : xs.flatMap((x, i) => orders(xs.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));

/** Each shape of history, with the versions that are current once all of it is here. */
const SHAPES: readonly [string, readonly Rec[], readonly string[]][] = [
  ['a line', [rec('a', 1), rec('b', 2, 'a'), rec('c', 3, 'b'), rec('d', 4, 'c')], ['d']],
  ['a fork', [rec('a', 1), rec('b', 2, 'a'), rec('c', 3, 'a'), rec('d', 4, 'c')], ['b', 'd']],
  ['a merge', [rec('a', 1), rec('b', 2, 'a'), rec('c', 3, 'a'), rec('d', 4, 'b', 'c')], ['d']],
];

/** The rule that is right only while a version comes before the one that replaces it. */
const parentsFirst = (arrived: readonly Rec[]): string[] => {
  let now: string[] = [];
  for (const r of arrived)
    now = [...now.filter((id) => r.refs.every((x) => x.target !== id)), r.id];
  return now.sort();
};

for (const [name, all, current] of SHAPES)
  it(`gives the same current versions of ${name} in all 24 orders, read after each arrival`, async () => {
    let old = 0;
    for (const order of orders(all)) {
      const store = memoryStore();
      const o = { schema, access: { may: () => true }, hash, now: () => 9, authentic: () => true };
      const db = clientOf(new Engine({ ...o, store }), 'ana');
      const seen: Rec[] = [];
      for (const r of order) {
        await store.append([r]);
        seen.push(r);
        const gone = new Set(seen.flatMap((x) => x.refs.map((y) => y.target)));
        const held = await db.plan.findMany({ asHeld: true });
        if (held.kind !== 'response') throw new Error('no answer');
        expect(held.value.map((x) => x.id).sort()).toEqual(
          seen.flatMap((x) => (gone.has(x.id) ? [] : [x.id])).sort(),
        );
      }
      const then = await db.plan.findMany({ asHeld: true, asOf: 3 });
      const upTo3 = all.slice(0, 3);
      const gone3 = new Set(upTo3.flatMap((x) => x.refs.map((y) => y.target)));
      expect(then).toMatchObject({
        value: upTo3.filter((x) => !gone3.has(x.id)).map((x) => ({ id: x.id })),
      });
      expect(await db.plan.findMany({ asHeld: true, orderBy: [{ id: 'asc' }] })).toMatchObject({
        value: current.map((id) => ({ id })),
      });
      if (parentsFirst(order).join() !== current.join()) old += 1;
    }
    // So the orders tell the two rules apart.
    expect(old).toBeGreaterThan(0);
  });
