/** The same question through Drizzle, over the tables of versions, and through PrismQL, over the log, has one answer. */
import { gen, mulberry32, type Gen } from '@cosys/meta';
import Database from 'better-sqlite3';
import * as orm from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as sqlite from 'drizzle-orm/sqlite-core';
import { expect, expectTypeOf, it } from 'vitest';

import { drizzleWith } from '../src/drizzle.ts';
import { tablesOf, versionedReads, type Draft } from '../src/index.ts';
import { askLog, conceptOf, fill, runner, schema, visitsLog } from './visits.test-util.ts';

const setUp = async () => {
  const log = await visitsLog();
  const file = new Database(':memory:');
  const offers = { drizzle: drizzleWith(sqlite) };
  const reads = versionedReads({ log, run: runner(file), schema, offers });
  return { log, reads, db: drizzle(file) };
};

it('offers what was handed over and nothing else', async () => {
  const { log, reads } = await setUp();
  expect(Object.keys(reads).sort()).toEqual(['drizzle', 'follow']);
  // @ts-expect-error Prisma was not handed over.
  expect(reads.prisma).toBeUndefined();
  const none = versionedReads({ log, run: async () => [], schema, offers: {} });
  expect(Object.keys(none)).toEqual(['follow']);
  // @ts-expect-error Nor was Drizzle here, though it is installed.
  expect(none.drizzle).toBeUndefined();
});

it('gives rows typed by the schema', async () => {
  const { log, reads, db } = await setUp();
  const { person, homeVisit, homeVisitVersions } = reads.drizzle;
  const [asha = ''] = await log.append([
    { concept: 'person@1', stamp: 1, entity: 'p:1', refs: [], body: { name: 'Asha' } },
  ]);
  const visit = (stamp: number, heartRate: number, refs: Draft['refs']): Draft => ({
    ...{ concept: 'home-visit@1', stamp, entity: 'v:1' },
    refs: [{ role: 'person', target: asha }, ...refs],
    body: { heartRate, place: 'home', isOpen: true },
  });
  const [first = ''] = await log.append([visit(2, 70, [])]);
  await log.append([visit(5, 72.5, [{ role: 'supersedes', target: first }])]);
  await reads.follow();
  const rows = db
    .select()
    .from(homeVisit)
    .innerJoin(person, orm.eq(person.id, homeVisit.personId))
    .all();
  expect(rows).toMatchObject([
    {
      home_visit: { heartRate: 72.5, drift: null, place: 'home', isOpen: true, doubted: false },
      person: { name: 'Asha' },
    },
  ]);
  type Row = (typeof rows)[number]['home_visit'];
  expectTypeOf<Row['heartRate']>().toEqualTypeOf<number>();
  expectTypeOf<Row['drift']>().toEqualTypeOf<number | null>();
  expectTypeOf<Row['place']>().toEqualTypeOf<'home' | 'clinic'>();
  expectTypeOf<Row['isOpen']>().toEqualTypeOf<boolean>();
  expectTypeOf<Row['personId']>().toEqualTypeOf<string | null>();
  const past = db
    .select({ heartRate: homeVisitVersions.heartRate, replacedAt: homeVisitVersions.replacedAt })
    .from(homeVisitVersions)
    .orderBy(homeVisitVersions.stamp)
    .all();
  expect(past).toEqual([
    { heartRate: 70, replacedAt: 5 },
    { heartRate: 72.5, replacedAt: null },
  ]);
});

it('refuses names that would be one column or one table', () => {
  const m = (fields: Record<string, { type: 'string' }>) => ({ concept: conceptOf('x'), fields });
  const text = { type: 'string' } as const;
  expect(() => tablesOf({ x: m({ heartRate: text, heart_rate: text }) })).toThrow('heart_rate');
  expect(() => tablesOf({ aB: m({}), a_b: m({}) })).toThrow('a_b');
});

/** A condition in PrismQL's Drizzle JSON, and the same made with Drizzle's own functions. */
type Pair = readonly [json: object, sql: orm.SQL];

it('answers as PrismQL does', async () => {
  const r = mulberry32(7);
  const below = (n: number) => Math.floor(r() * n);
  const { log, reads, db } = await setUp();
  const prism = askLog(log);
  const { homeVisit: visit } = reads.drizzle;
  const visits = await fill(log, below);
  await reads.follow();

  const leaf: Gen<Pair> = (g) => {
    const [name, values] = gen.pick([
      ['heartRate', [0.5, 1.5, 2.5]],
      ['drift', [-1, 0, 1]],
      ['place', ['home', 'clinic']],
      ['isOpen', [true, false]],
    ] as const)(g);
    const column = visit[name] as orm.Column;
    const value = () => gen.pick(values as readonly (string | number | boolean)[])(g);
    const v = value();
    const what = g();
    if (what < 0.1) return [{ [name]: { isNull: true } }, orm.isNull(column)];
    if (what < 0.2) return [{ [name]: { isNotNull: true } }, orm.isNotNull(column)];
    if (name === 'isOpen') return [{ isOpen: { eq: v } }, orm.eq(column, v)];
    if (what < 0.35) {
      const two = [v, value()];
      return g() < 0.5
        ? [{ [name]: { in: two } }, orm.inArray(column, two)]
        : [{ [name]: { notIn: two } }, orm.notInArray(column, two)];
    }
    if (name === 'place' && what < 0.6) {
      const like = gen.pick(['h%', '%ic', '%om%', '%'])(g);
      return [{ place: { like } }, orm.like(column, like)];
    }
    const op = gen.pick(['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const)(g);
    return [{ [name]: { [op]: v } }, orm[op](column, v)];
  };
  const tree =
    (depth: number): Gen<Pair> =>
    (g) => {
      const what = depth === 0 ? 0 : g();
      if (what < 0.3) return leaf(g);
      const [a, x] = tree(depth - 1)(g);
      if (what < 0.55) return [{ NOT: a }, orm.not(x)];
      const [b, y] = tree(depth - 1)(g);
      return what < 0.8
        ? [{ AND: [a, b] }, orm.and(x, y) as orm.SQL]
        : [{ OR: [a, b] }, orm.or(x, y) as orm.SQL];
    };
  const all = db.select().from(visit).all().length;
  expect(all).toBeGreaterThan(20);
  expect(all).toBeLessThan(visits);
  let found = 0;
  for (let n = 0; n < 600; n++) {
    const [where, sql] = tree(2)(r);
    const said = await prism.drizzle({ homeVisit: { select: { where } } } as never, {
      asHeld: true,
    });
    const o = said as unknown as { kind: string; value: { id: string }[] };
    if (o.kind !== 'response') throw new Error(JSON.stringify([where, o]));
    const theirs = db
      .select()
      .from(visit)
      .where(orm.and(orm.eq(visit.doubted, false), sql))
      .orderBy(visit.id)
      .all()
      .map(({ replacedAt, doubted, personId, drift, ...row }) => ({
        ...row,
        ...(drift === null ? {} : { drift }),
      }));
    const ours = [...o.value].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(theirs, JSON.stringify(where)).toEqual(ours);
    found += ours.length;
  }
  expect(found / (600 * all)).toBeGreaterThan(0.2);
  expect(found / (600 * all)).toBeLessThan(0.8);
});
