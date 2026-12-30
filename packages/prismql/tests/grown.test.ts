/** What is added to records already indexed gives the answers of an index made anew, and changes none that was handed out. */
import { gen, mulberry32, type Gen, type Rec } from '@cosys/meta';
import { expect, it } from 'vitest';

import { hash, schema } from './fixture.test-util.ts';
import {
  clientOf,
  Engine,
  evaluate,
  Held,
  memoryStore,
  pairOf,
  type ReadRequest,
  type Store,
  type Void,
} from '../src/index.ts';

const forgetful = ({ append, scan }: Store): Store => ({ append, scan });
const PEOPLE = ['p', 'q', 'r'];

/**
 * A history as people make one: versions that follow any earlier one or two, so there are lines, forks and merges, deletions
 * with a request that comes before, after or never, and readings. Most come in order, and some versions before their parent.
 */
const history =
  (length: number, late: number, shut: number): Gen<Rec[]> =>
  (r) => {
    const made: Rec[] = [];
    for (let i = 0; i < length; i++) {
      const entity = gen.pick(PEOPLE)(r);
      const kin = made.filter((x) => x.entity === entity);
      const some = (concept: string): string[] => {
        const of = kin.filter(
          (x) => x.concept === concept && x.refs.every((y) => y.role !== 'retracts'),
        );
        const near = r() < 0.7 ? of.slice(-1) : [gen.pick(of.length > 0 ? of : [null])(r)];
        return [...new Set([...near, ...(r() < 0.3 ? of.slice(-3, -2) : [])])].flatMap((x) =>
          x ? [x.id] : [],
        );
      };
      const what = r();
      const to = (role: string, targets: string[]) => targets.map((target) => ({ role, target }));
      const ask = `ask:${gen.int(0, length)(r)}`;
      const [concept, refs, body]: [string, Rec['refs'], unknown] =
        what < 0.45
          ? [
              'person@1',
              to('supersedes', some('person@1')),
              { name: `${entity}${gen.int(0, 4)(r)}` },
            ]
          : what < 0.6
            ? [
                'person@1',
                [...to('retracts', some('person@1').slice(0, 1)), ...to('answers', [ask])],
                null,
              ]
            : what < 0.7
              ? [
                  'deletion-request@1',
                  to('asks', r() < 0.3 ? ['*'] : some('person@1')),
                  { basis: 'legal', reason: 'asked' },
                ]
              : [
                  'reading@1',
                  to('person', some('person@1').slice(0, 1)),
                  { value: gen.int(0, 5)(r), place: 'home' },
                ];
      if (body === null && refs.every((x) => x.role !== 'retracts')) continue;
      const rec = {
        id: hash(`${i} ${r()}`),
        concept,
        author: 'ana',
        stamp: i + 1,
        entity,
        refs,
        body,
      };
      made.push(
        concept === 'deletion-request@1'
          ? { ...rec, id: `ask:${gen.int(0, length)(r)}:${i}` }
          : rec,
      );
    }
    // A deletion names a request by its number, so give it one that is there, whenever that comes.
    const asks = made.filter((x) => x.concept === 'deletion-request@1').map((x) => x.id);
    const out = made.map((x): Rec => ({
      ...x,
      refs: x.refs.map((y) =>
        y.role === 'answers' && asks.length > 0 ? { ...y, target: gen.pick(asks)(r) } : y,
      ),
    }));
    for (let i = 1; i < out.length; i++)
      if (r() < late) {
        const [x] = out.splice(i, 1) as [Rec];
        out.splice(Math.max(0, i - gen.int(1, 6)(r)), 0, x);
      }
    return out.map((x) => (r() < shut ? { ...x, entity: '', body: { '@redacted': [] } } : x));
  };

const READS = [
  { op: 'findMany', concept: 'person', args: {} },
  { op: 'findMany', concept: 'person', args: { where: { name: { gte: 'q1' } } } },
  { op: 'findMany', concept: 'person', args: { where: { name: 'p2' }, versions: 'all' } },
  { op: 'findMany', concept: 'person', args: { versions: 'all', include: { readings: true } } },
  {
    op: 'findMany',
    concept: 'reading',
    args: { where: { value: { in: [2, 5] } }, include: { person: true } },
  },
  { op: 'aggregate', concept: 'reading', args: { _count: true, _sum: { value: true } } },
] as unknown as ReadRequest[];

for (const [name, late, shut] of [
  ['in order', 0, 0],
  ['with late ones', 0.15, 0],
  ['with closed ones', 0.05, 0.05],
  ['with many late and closed ones', 0.4, 0.3],
] as const)
  it(`records added ${name} are answered from as all of them are`, () => {
    const r = mulberry32(7);
    const answers = (h: Held): unknown => [
      READS.map((q) => evaluate(h, q, false)),
      h.behind,
      h.count,
      h.seen.map((x) => x.id),
    ];
    let [grown, older, closed] = [0, 0, 0];
    for (let run = 0; run < 60; run++) {
      const all = history(60, late, shut)(r);
      const asOf = r() < 0.3 ? 40 : undefined;
      let held = new Held(schema, [], asOf);
      const before: [Held, unknown][] = [];
      for (let i = 0; i < all.length;) {
        const n = r() < 0.1 ? 40 : gen.int(1, 4)(r);
        const came = all.slice(i, i + n);
        if (i > 0 && came.some((x) => x.stamp < (all[i - 1] as Rec).stamp)) older++;
        if (came.some((x) => x.entity === '')) closed++;
        const next = held.with(came);
        i += n;
        grown++;
        held = next as Held;
        const fresh = answers(new Held(schema, all.slice(0, i), asOf));
        // Twice, since a column gets its order at the second time.
        expect(answers(held)).toEqual(fresh);
        expect(answers(held)).toEqual(fresh);
        before.push([held, fresh]);
      }
      for (const [h, said] of before) expect(answers(h)).toEqual(said);
      // Only the newest is added to, while they share one index. Another is left as it was.
      const [first] = before[0] as [Held, unknown];
      if (first !== held)
        expect(first.with([{ ...(all[0] as Rec), id: 'new', stamp: 99 }])).toBeNull();
    }
    expect(grown).toBeGreaterThan(300);
    expect(older > 10).toBe(late > 0);
    expect(closed > 10).toBe(shut > 0);
  });

/** Pairs that count for nothing are given as they are found, and one between records that are both held asks for a new index. */
it('pairs without a say are added with the records they come with', () => {
  const r = mulberry32(5);
  let [grown, anew] = [0, 0];
  for (let run = 0; run < 60; run++) {
    const all = history(50, 0.2, 0.2)(r);
    // As an engine judges them: a closed record behind the pair, of an author who had no say. Some answer several requests.
    const judged = new Map(all.map((x) => [x.id, r() < 0.4]));
    const asks = all.filter((x) => x.concept === 'deletion-request@1');
    for (const [i, x] of all.entries())
      if (asks.length > 0 && x.refs.some((y) => y.role === 'answers') && r() < 0.5)
        all[i] = {
          ...x,
          refs: [...x.refs, { role: 'answers', target: (gen.pick(asks)(r) as Rec).id }],
        };
    const voidIn = (some: readonly Rec[]): Void => {
      const byId = new Map(some.map((x) => [x.id, x]));
      const out = new Map<string, { later: string; target: string }>();
      for (const x of some)
        for (const { role, target } of x.refs) {
          const t = byId.get(target);
          if ((role !== 'supersedes' && role !== 'retracts') || !t || t.entity === '') continue;
          const asked = x.refs.flatMap((y) => (y.role === 'answers' ? [byId.get(y.target)] : []));
          if ([x, ...asked].some((y) => y?.entity === '' && judged.get(y.id)))
            out.set(pairOf(x.id, target), { later: x.id, target });
        }
      return out;
    };
    const answers = (h: Held): unknown => [
      READS.map((q) => evaluate(h, q, false)),
      h.behind,
      h.count,
    ];
    let held = new Held(schema, []);
    for (let i = 0; i < all.length;) {
      const n = gen.int(1, 4)(r);
      const now = all.slice(0, i + n);
      const anewly = new Held(schema, now, undefined, voidIn(now));
      const next = held.with(all.slice(i, i + n), voidIn(now));
      i += n;
      if (next) grown++;
      else anew++;
      held = next ?? anewly;
      expect(answers(held)).toEqual(answers(anewly));
    }
  }
  expect(grown).toBeGreaterThan(300);
  expect(anew).toBeGreaterThan(0);
});

const everything = (store: Store): Store => ({
  append: store.append,
  scan: store.scan,
  ...(store.mark && { mark: store.mark }),
  ...(store.addedSince && { addedSince: store.addedSince }),
});

for (const [name, late, shut, fewOnly] of [
  ['in order', 0, 0, false],
  ['with late ones', 0.2, 0, false],
  ['with closed ones', 0.1, 0.1, false],
  ['with late ones, of one entity at a time', 0.2, 0, true],
  ['with closed ones, of one entity at a time', 0.1, 0.03, true],
] as const)
  it(`an engine that adds to what it kept answers as one that keeps nothing: ${name}`, async () => {
    const r = mulberry32(11);
    for (let run = 0; run < 40; run++) {
      const all = history(40, late, shut)(r);
      const barred = new Set<string>();
      const access = {
        may: (who: string, ability: string, entity: string) =>
          !barred.has(`${ability} ${entity}`) && !(who === 'bo' && entity === 'q'),
      };
      const o = { schema, access, hash, now: () => 99, authentic: () => true };
      const store = memoryStore();
      const [keeps, loads] = [
        new Engine({ ...o, store: everything(store) }),
        new Engine({ ...o, store: forgetful(store) }),
      ];
      const taken: [unknown, string][] = [];
      for (let i = 0; i < all.length;) {
        const n = gen.int(1, 4)(r);
        // At times nothing comes between two reads.
        if (r() < 0.8) {
          await store.append(all.slice(i, i + n));
          i += n;
        }
        if (r() < 0.15) {
          const one = `${gen.pick(['read', 'write'])(r)} ${gen.pick(PEOPLE)(r)}`;
          if (!barred.delete(one)) barred.add(one);
        }
        const key = r() < 0.3 ? 'bo' : 'ana';
        const q = gen.pick(READS)(r);
        const about = fewOnly || r() < 0.4 ? { where: { entity: gen.pick(PEOPLE)(r) } } : {};
        const asked = {
          ...q,
          args: { ...q.args, ...about, asHeld: true, ...(r() < 0.3 && { asOf: 20 }) },
        };
        // Two reads at once share what was kept.
        const [mine, again, right] = await Promise.all([
          keeps.run(key, asked),
          keeps.run(key, asked),
          loads.run(key, asked),
        ]);
        expect(mine, JSON.stringify(asked)).toEqual(right);
        expect(again).toEqual(right);
        taken.push([mine, JSON.stringify(right)]);
      }
      for (const [mine, then] of taken) expect(JSON.stringify(mine)).toBe(then);
    }
  });

it('reads one record again without its history, after nothing and after one update', async () => {
  let [scanned, t] = [0, 0];
  const store = memoryStore();
  const counted: Store = {
    ...everything(store),
    scan: async (s) => {
      const out = await store.scan(s);
      scanned += out.length;
      return out;
    },
  };
  const access = { may: () => true };
  const o = { schema, access, hash, now: () => ++t, authentic: () => true };
  const db = clientOf(new Engine({ ...o, store: counted }), 'ana');
  const versions: Rec[] = [];
  for (let i = 0; i < 300; i++)
    versions.push({
      id: hash(`v${i}`),
      ...{ concept: 'draft@1', author: 'ana', stamp: ++t, entity: 'a' },
      refs: i === 0 ? [] : [{ role: 'supersedes', target: hash(`v${i - 1}`) }],
      body: { text: `${i}` },
    });
  await store.append(versions);
  const texts = async (): Promise<unknown> => {
    const read = await db.draft.findMany({ where: { entity: 'a' }, asHeld: true });
    return read.kind === 'response' && read.value.map((x) => x.text);
  };
  expect(await texts()).toEqual(['299']);
  expect(scanned).toBeGreaterThanOrEqual(300);
  scanned = 0;
  expect(await texts()).toEqual(['299']);
  expect(scanned).toBe(0);
  await store.append([
    {
      ...(versions[299] as Rec),
      ...{ id: hash('next'), stamp: ++t, body: { text: 'next' } },
      refs: [{ role: 'supersedes', target: hash('v299') }],
    },
  ]);
  expect(await texts()).toEqual(['next']);
  expect(scanned).toBeLessThan(5);
});

it('tells a subscriber of no answer that says the same', async () => {
  let t = 0;
  const o = { schema, access: { may: () => true }, hash, now: () => ++t, authentic: () => true };
  const db = clientOf(new Engine({ ...o, store: memoryStore() }), 'ana');
  await db.draft.create({ data: { entity: 'a', text: 'one' } });
  const seen: unknown[] = [];
  const { unsubscribe } = db.draft
    .latest({ where: { entity: 'a' } })
    .subscribe((x) => void seen.push(x));
  const settle = (): Promise<void> => new Promise((go) => setTimeout(go, 20));
  await settle();
  await db.draft.latest();
  await db.draft.create({ data: { entity: 'b', text: 'two' } });
  await settle();
  expect(seen).toHaveLength(1);
  await db.draft.create({ data: { entity: 'a', text: 'three' } });
  await settle();
  unsubscribe();
  expect(seen).toHaveLength(2);
});
