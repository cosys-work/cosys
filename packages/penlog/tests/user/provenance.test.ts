import { readFileSync } from 'node:fs';

import { gen, mulberry32 } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { MIN_SUM, type Unital } from '../../src/user/arrays.ts';
import { marked } from '../../src/user/marked.ts';
import {
  paths,
  REACHED,
  ROUTE,
  SHORTEST,
  TOTAL,
  WHY,
  WIDEST,
  type Link,
  type Worth,
} from '../../src/user/paths.ts';
import { judge } from '../../src/user/plan.ts';
import plans from './plans.json';
import {
  COUNTED,
  gathered,
  levelOf,
  levels,
  readAs,
  SETS,
  trusting,
  type Derived,
  type Origin,
  type Reading,
} from '../../src/user/provenance.ts';
import { FREE, TABLES } from '../../src/user/queries.ts';
import { Sql, type SqlRow } from '../../src/user/sql.ts';

const planOf = (sql: string): Uint8Array =>
  new Uint8Array(Buffer.from((plans as Record<string, string>)[sql] as string, 'base64'));

const IDS = ['a', 'b', 'c', 'd'];
const AUTHORS = ['ana', 'bo', 'cy'];
const sources = new Map<string, Origin>(
  IDS.map((id, i) => [
    id,
    { id, concept: 'x@1', author: AUTHORS[i % 3] as string, stamp: i } as const,
  ]),
);
const column = (name: string) => ({ name, total: null });
const derivedOf = (rows: readonly SqlRow[], marks: readonly string[]): Derived => ({
  ...{ kind: 'response', standing: 'settled', redacted: [], moved: [], totals: [], sources },
  rows: gathered(rows, { columns: [column('k')], marks, groups: [] }),
});
/** Rows of two joined tables, where the second has no record now and then. */
const drawn = (r: () => number, keys: readonly string[]): SqlRow[] =>
  Array.from({ length: gen.int(0, 8)(r) }, () => ({
    k: gen.pick([...keys])(r),
    m0: gen.pick(IDS)(r),
    m1: r() < 0.3 ? null : gen.pick(IDS)(r),
  }));

/** The laws of a commutative semiring, over a few of its values. */
function ringLaws<T>({ zero, one, plus, times }: Unital<T>, values: readonly T[]): void {
  const all = [zero, one, ...values];
  for (const a of all) {
    expect(plus(zero, a)).toEqual(a);
    expect(times(one, a)).toEqual(a);
    expect(times(zero, a)).toEqual(zero);
    for (const b of all) {
      expect(plus(a, b)).toEqual(plus(b, a));
      expect(times(a, b)).toEqual(times(b, a));
      for (const c of all) {
        expect(plus(plus(a, b), c)).toEqual(plus(a, plus(b, c)));
        expect(times(times(a, b), c)).toEqual(times(a, times(b, c)));
        expect(times(a, plus(b, c))).toEqual(plus(times(a, b), times(a, c)));
      }
    }
  }
}

describe('a reading of provenance', () => {
  it('is a commutative semiring', () => {
    ringLaws(COUNTED.ring, [2, 3]);
    ringLaws(SETS.ring, [[['a']], [['b']], [['a'], ['b', 'c']]]);
    ringLaws(trusting([]).ring, []);
    ringLaws(MIN_SUM, [1, 4]);
    ringLaws(levels(['open', 'team', 'closed']), ['team', 'closed']);
    expect(() => levels([])).toThrow('each once');
    expect(() => levels(['a', 'a'])).toThrow('each once');
  });

  it('adds over a union and multiplies over a join, as reading the parts does', () => {
    const r = mulberry32(3);
    const readings: readonly Reading<unknown>[] = [
      COUNTED,
      SETS,
      trusting(['ana', 'cy']),
      { ring: MIN_SUM, of: (x) => x.stamp + 1 },
      { ring: levels(['ana', 'bo', 'cy']), of: (x) => x.author },
    ] as Reading<unknown>[];
    for (let run = 0; run < 200; run++) {
      const [a, b] = [drawn(r, ['k']), drawn(r, ['k'])];
      const marks = ['m0', 'm1'];
      const pairs = a.flatMap((x) =>
        b.map((y) => ({ k: 'k', m0: x['m0'], m1: x['m1'], m2: y['m0'], m3: y['m1'] }) as SqlRow),
      );
      for (const reading of readings) {
        const { ring } = reading;
        const of = (rows: readonly SqlRow[], m = marks) =>
          readAs(derivedOf(rows, m), reading)[0]?.worth ?? ring.zero;
        expect(of([...a, ...b])).toEqual(ring.plus(of(a), of(b)));
        expect(of(pairs, ['m0', 'm1', 'm2', 'm3'])).toEqual(ring.times(of(a), of(b)));
      }
    }
  });

  it('puts what it finds in one order, whatever order it came in', () => {
    const r = mulberry32(8);
    for (let run = 0; run < 50; run++) {
      const rows = drawn(r, ['x', 'y', 'z']);
      const same = derivedOf([...rows].reverse(), ['m0', 'm1']).rows;
      expect(same).toEqual(derivedOf(rows, ['m0', 'm1']).rows);
    }
  });

  it('adds up totals, and takes all ways into their level', () => {
    const columns = [
      column('k'),
      ...(['count', 'max', 'min'] as const).map((t) => ({ name: t, total: t })),
    ];
    const rows = [
      { k: 1, count: 'x', max: 'é', min: 'é', m0: 'a' },
      { k: 1, count: null, max: null, min: null, m0: 'b' },
      { k: 1, count: 'y', max: 'z', min: 'z', m0: 'c' },
      { k: 1, count: 'y', max: 'z', min: 'z', m0: 'c' },
      { k: 2, count: null, max: null, min: null, m0: 'd' },
    ];
    const found = gathered(rows, { columns, marks: ['m0'], groups: [] });
    expect(found.map((x) => x.row)).toEqual([
      { k: 1, count: 3, max: 'é', min: 'z' },
      { k: 2, count: 0, max: null, min: null },
    ]);
    expect(found[0]?.ways.map((w) => [w.records, w.times])).toEqual([
      [['a'], 1],
      [['b'], 1],
      [['c'], 2],
    ]);
    const all = { ...derivedOf([], []), rows: found };
    const level = (totals: readonly string[]) =>
      levelOf({ ...all, totals }, ['ana', 'bo', 'cy'], (x) => x.author as 'ana').map(
        (x) => x.level,
      );
    expect(level(['count', 'max', 'min'])).toEqual(['cy', 'ana']);
    expect(level([])).toEqual(['ana', 'ana']);
  });
});

describe('the vectors that Rust keeps to as well', () => {
  const text = readFileSync(new URL('../../vectors/semirings.json', import.meta.url), 'utf8');
  const { records, walks, reads } = JSON.parse(text) as {
    records: Origin[];
    walks: { links: Link[]; most: number | null; worths: Record<string, unknown> }[];
    reads: ({ ways: { records: string[]; times: number }[] } & Record<string, unknown>)[];
  };
  const asSaid = (x: unknown): unknown =>
    typeof x === 'number' && !Number.isFinite(x) ? String(x) : x;

  it('give each place its worth', async () => {
    const all = {
      reached: REACHED,
      shortest: SHORTEST,
      widest: WIDEST,
      total: TOTAL,
      shown: ROUTE,
      sets: WHY,
    };
    const base = { concept: 'link@1', author: 'ana', stamp: 1, entity: '', refs: [] };
    for (const { links, most, worths } of walks) {
      const log = new Log({ engine: memoryEngine(), door: () => null });
      if (links.length > 0)
        await log.append(links.map(({ record, ...body }) => ({ ...base, id: record, body })));
      for (const [name, worth] of Object.entries(all)) {
        const along = { concept: 'link@1', from: 'from', to: 'to', weight: 'weight' };
        const q = {
          from: 'a',
          along,
          worth: worth as Worth<unknown>,
          ...(most !== null && { most }),
        };
        const found = await paths(log, q).then(
          ({ value }) => Object.fromEntries([...value].map(([at, x]) => [at, asSaid(x)])),
          (e: Error) => ({ fails: e.message }),
        );
        expect(found).toEqual(worths[name]);
      }
    }
  });

  it('read provenance alike', () => {
    const order = ['ana', 'bo', 'cy'];
    const from = new Map(records.map((x) => [x.id, x]));
    for (const { ways, ...want } of reads) {
      const row = { row: {}, ways: ways.map((w) => ({ ...w, adds: {} })) };
      const all: Derived = { ...derivedOf([], []), sources: from, rows: [row] };
      const as = <T>(reading: Reading<T>): unknown => asSaid(readAs(all, reading)[0]?.worth);
      const level = as({ ring: levels(order), of: (x) => x.author }) as string | null;
      expect({
        counted: as(COUNTED),
        sets: as(SETS),
        trusted: as(trusting(['ana', 'cy'])),
        cost: as({ ring: MIN_SUM, of: (x) => x.stamp / 10 }),
        level: level === null ? null : order.indexOf(level),
      }).toEqual(want);
    }
  });
});

describe('a plan that says which records its rows come from', () => {
  it('is made of each free query but those with a condition on a total, and is free itself', () => {
    const refused = FREE.flatMap((q) => {
      const made = marked(planOf(q), () => true, { most: 10 });
      if (typeof made === 'string') return [[q, made]];
      // It ends in a limit, which the judge does not take, and is otherwise as free as it was.
      const all = marked(planOf(q), () => true);
      if (typeof all === 'string') throw new Error(all);
      const verdict = judge(all.plan);
      expect([q, verdict.standing]).toEqual([q, 'free']);
      if (verdict.standing !== 'free') return [];
      const was = judge(planOf(q));
      expect(all.marks).toHaveLength(was.standing === 'free' ? was.reads.length : 0);
      expect(verdict.columns.map((c) => c.name)).toEqual([
        ...all.columns.map((c) => c.name),
        ...all.marks,
        ...all.groups,
      ]);
      return [];
    });
    expect(refused).toMatchInlineSnapshot(`
      [
        [
          "select count(distinct e) c from r",
          "a count of rows that stand for several",
        ],
        [
          "select e, count(*) filter (where n > 2) c from r group by e",
          "a total counts only the rows that pass a filter of its own",
        ],
        [
          "select e, count(distinct n) c from r group by e",
          "a count of rows that stand for several",
        ],
        [
          "select e from r group by e having count(*) >= 3",
          "a total is used to work out something else",
        ],
        [
          "select e from r group by e having not (count(*) < 3)",
          "a total is used to work out something else",
        ],
        [
          "select e from r group by e having 3 <= count(*) and min(n) <= 1",
          "a total is used to work out something else",
        ],
        [
          "select e from r group by e having max(n) > 4 or count(*) > 5",
          "a total is used to work out something else",
        ],
        [
          "with a as (select e, count(*) c from r group by e) select a.e, s.q from a join s on a.c >= 2",
          "a total is used to work out something else",
        ],
        [
          "select max(c) m from (select count(*) c from r group by e)",
          "a total is used to work out something else",
        ],
      ]
    `);
  });

  it('refuses a row asked for by a total or by a column that is not there', () => {
    const plan = planOf('select e, count(*) c, max(n) high, min(n) low from r group by e');
    const ask = (where: SqlRow) => marked(plan, () => true, { where });
    expect(ask({ high: 3 })).toBe('high is a total, and a row is asked for by its other columns');
    expect(ask({ nope: 3 })).toBe('the answer has no column nope');
    expect(typeof ask({ e: null })).toBe('object');
  });

  it('is run by the engine with one more column, and gives its sources', async () => {
    const log = new Log({ engine: memoryEngine(), door: () => null });
    const one = { concept: 'reading@1', entity: 'p1', refs: [], stamp: 1, body: {} };
    await log.append([
      { ...one, id: 'r1', author: 'ana' },
      { ...one, id: 'r2', author: 'bo' },
    ]);
    const q = 'select distinct e from r';
    const sql = new Sql({
      log,
      tables: TABLES,
      engine: {
        produceSubstrait: async () => planOf(q),
        runSubstrait: async ({ r: table }) => {
          const at = (name: string) => table?.columns.findIndex(([n]) => n === name) ?? -1;
          return (table?.rows ?? []).map((row) => ({
            e: row[at('e')] ?? null,
            '@record0': row[at('@record')] ?? null,
          }));
        },
      },
    });
    const found = await sql.derive(q);
    expect(found).toMatchObject({
      rows: [{ row: { e: 'p1' }, ways: [{ records: ['r1'] }, { records: ['r2'] }] }],
    });
    if (found.kind === 'response')
      expect([...found.sources.values()].map((x) => x.author)).toEqual(['ana', 'bo']);
    expect(await sql.derive(q, { most: 1 })).toMatchObject({ kind: 'refusal' });
  });
});
