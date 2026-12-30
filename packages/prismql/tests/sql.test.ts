import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzle as proxy } from 'drizzle-orm/sqlite-proxy';
import { gen, mulberry32, penGuard } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import {
  drizzleRunner,
  ledgerSql,
  memoryStore,
  sqlStore,
  type SqlRunner,
  type Store,
} from '../src/index.ts';
import { engineOf } from './engine.test-util.ts';
import { readGen, recordGen } from './fixture.test-util.ts';
import { storeLaws } from '../src/testing.ts';

function database(): InstanceType<typeof Database> {
  const db = new Database(':memory:');
  for (const s of ledgerSql('sqlite')) db.exec(s);
  return db;
}
const direct =
  (db: InstanceType<typeof Database>): SqlRunner =>
  async (text, params, columns) => {
    const s = db.prepare(text);
    return columns ? (s.all(...params) as never) : (s.run(...params), []);
  };
const store = (run: SqlRunner): Store => sqlStore({ dialect: 'sqlite', run });

describe('SQLite', () => {
  it('keeps the store laws through a driver', () =>
    storeLaws(async () => store(direct(database())), { runs: 60 }));
  it('keeps the store laws through Drizzle', () =>
    storeLaws(async () => store(drizzleRunner(drizzle(database()), sql)), { runs: 60 }));
  it('keeps the store laws through the sqlite-proxy executor the apps use', () =>
    storeLaws(
      async () => {
        const db = database();
        const through = proxy(async (text, params, method) => {
          const s = db.prepare(text);
          if (method === 'run') return (s.run(...params), { rows: [] });
          return { rows: s.raw().all(...params) as unknown[] };
        });
        return store(drizzleRunner(through, sql));
      },
      { runs: 60 },
    ));

  it('gives every answer memory gives', async () => {
    const r = mulberry32(21);
    for (let run = 0; run < 40; run++) {
      const records = [
        ...new Map(
          gen
            .array(
              recordGen,
              9,
            )(r)
            .map((x) => [x.id, x]),
        ).values(),
      ];
      const [a, b] = [memoryStore(), store(drizzleRunner(drizzle(database()), sql))];
      await a.append(records);
      await b.append(records);
      for (let i = 0; i < 6; i++) {
        const q = readGen(r);
        expect(await engineOf(b).run('ana', q)).toEqual(await engineOf(a).run('ana', q));
      }
    }
  });

  it('takes more values than one statement can hold', async () => {
    const s = store(direct(database()));
    const many = Array.from({ length: 1234 }, (_, i) => ({
      id: `r${i}`,
      concept: 'reading@1',
      author: 'ana',
      stamp: i,
      entity: `e${i}`,
      refs: [{ role: 'person', target: `t${i}` }],
      body: {},
    }));
    await s.append(many);
    expect(
      await s.scan({ ids: many.map((x) => x.id), targets: many.map((x) => x.refs[0]!.target) }),
    ).toHaveLength(1234);
  });

  it('is written in pen, whoever writes', async () => {
    const db = database();
    const texts: string[] = [];
    const run = direct(db);
    const s = store((text, ...rest) => (texts.push(text), run(text, ...rest)));
    await s.append([
      {
        id: 'a',
        concept: 'c',
        author: 'ana',
        stamp: 1,
        entity: 'e',
        refs: [{ role: 'r', target: 't' }],
        body: 1,
      },
    ]);
    await s.scan({ targets: ['t'] });
    expect(texts.length).toBeGreaterThan(3);
    for (const t of texts) expect(penGuard(t)).toBeNull();
    for (const t of ['prism_records', 'prism_refs']) {
      expect(() => db.exec(`delete from ${t}`)).toThrow(/written in pen/);
      const column = t === 'prism_refs' ? 'target' : 'body';
      expect(() => db.exec(`update ${t} set ${column} = 'x'`)).toThrow(/written in pen/);
    }
    expect(() =>
      db.exec(
        `insert or replace into prism_records select id, concept, author, stamp, entity, refs, 'x' from prism_records`,
      ),
    ).toThrow();
  });
});
