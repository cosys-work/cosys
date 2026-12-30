import Database from 'better-sqlite3';
import { expect, it } from 'vitest';

import { gen, mulberry32, type Gen } from '@cosys/meta';

import { engineOf } from '../engine.test-util.ts';
import { schema } from '../fixture.test-util.ts';
import { requestOf, type Outcome } from '../../src/index.ts';

/** A condition as Drizzle's JSON and as the SQL Drizzle would send. */
type Pair = readonly [json: object, sql: string];

const sqlOf = (v: string | number): string => (typeof v === 'string' ? `'${v}'` : String(v));
const leaf: Gen<Pair> = (r) => {
  const [column, values] = gen.pick([
    ['value', [1, 2, 3]],
    ['drift', [-1, 0, 1]],
    ['place', ['home', 'clinic']],
  ] as const)(r);
  const one = (): string | number => gen.pick(values as readonly (string | number)[])(r);
  const v = one();
  const what = r();
  if (what < 0.2)
    return r() < 0.5
      ? [{ [column]: { isNull: true } }, `${column} IS NULL`]
      : [{ [column]: { isNotNull: true } }, `${column} IS NOT NULL`];
  if (what < 0.35) {
    const two = [v, one()];
    const sql = two.map(sqlOf).join(', ');
    return r() < 0.5
      ? [{ [column]: { in: two } }, `${column} IN (${sql})`]
      : [{ [column]: { notIn: two } }, `${column} NOT IN (${sql})`];
  }
  if (what < 0.45) {
    const p = gen.pick(['h%', '%ic', '%om%', '%', 'home'])(r);
    return r() < 0.5
      ? [{ place: { like: p } }, `place LIKE '${p}'`]
      : [{ place: { notLike: p } }, `place NOT LIKE '${p}'`];
  }
  const [op, sign] = gen.pick([
    ['eq', '='],
    ['ne', '<>'],
    ['gt', '>'],
    ['gte', '>='],
    ['lt', '<'],
    ['lte', '<='],
  ] as const)(r);
  return [{ [column]: { [op]: v } }, `${column} ${sign} ${sqlOf(v)}`];
};
const tree =
  (depth: number): Gen<Pair> =>
  (r) => {
    const what = depth === 0 ? 0 : r();
    if (what < 0.3) return leaf(r);
    const [a, x] = tree(depth - 1)(r);
    if (what < 0.55) return [{ NOT: a }, `NOT (${x})`];
    const [b, y] = tree(depth - 1)(r);
    return what < 0.8
      ? [{ AND: [a, b] }, `((${x}) AND (${y}))`]
      : [{ OR: [a, b] }, `((${x}) OR (${y}))`];
  };

it('a Drizzle condition keeps the rows SQLite keeps', async () => {
  const file = new Database(':memory:');
  file.exec('CREATE TABLE reading (id TEXT, value REAL, drift REAL, place TEXT)');
  const add = file.prepare('INSERT INTO reading VALUES (?, ?, ?, ?)');
  const engine = engineOf();
  for (const value of [1, 2, 3])
    for (const drift of [null, -1, 0, 1])
      for (const place of ['home', 'clinic']) {
        const data = { entity: 'e', value, place, ...(drift === null ? {} : { drift }) };
        const o = await engine.run('ana', { op: 'create', concept: 'reading', args: { data } });
        if (o.kind !== 'effect') throw new Error(JSON.stringify(o));
        add.run(o.record.id, value, drift, place);
      }
  const r = mulberry32(1);
  let kept = 0;
  for (let n = 0; n < 4000; n += 1) {
    const [where, sql] = tree(2)(r);
    const { request } = requestOf(schema, 'drizzle', { reading: { select: { where } } });
    const o = (await engine.run('ana', request)) as Outcome;
    if (o.kind !== 'response') throw new Error(`${sql}: ${JSON.stringify(o)}`);
    const ours = (o.value as { id: string }[]).map((x) => x.id).sort();
    const theirs = (file.prepare(`SELECT id FROM reading WHERE ${sql}`).all() as { id: string }[])
      .map((x) => x.id)
      .sort();
    expect(ours, sql).toEqual(theirs);
    kept += ours.length;
  }
  // The conditions tell rows apart: neither all nor none.
  expect(kept / (4000 * 24)).toBeGreaterThan(0.2);
  expect(kept / (4000 * 24)).toBeLessThan(0.8);
});
