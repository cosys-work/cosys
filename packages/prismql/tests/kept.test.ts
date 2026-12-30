import { gen, mulberry32, type Rec } from '@cosys/meta';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { recordGen, readGen, hash, schema } from './fixture.test-util.ts';
import { Engine, ledgerSql, memoryStore, sqlStore, type Access, type Store } from '../src/index.ts';

/** A store that says nothing of its changes, so an engine over it loads everything for each read. */
const forgetful = ({ append, scan }: Store): Store => ({ append, scan });

function sqliteStore(): Store {
  const db = new Database(':memory:');
  for (const text of ledgerSql('sqlite')) db.exec(text);
  return sqlStore({
    dialect: 'sqlite',
    run: async (text, params, columns) => {
      const s = db.prepare(text);
      if (columns) return s.all(...params) as Record<string, unknown>[];
      s.run(...params);
      return [];
    },
  });
}

/** Records as a sealed log gives them once some were redacted. */
const shut = (x: Rec): Rec => ({ ...x, entity: '', body: { '@redacted': [] } });

describe('what an engine keeps from one read to the next', () => {
  for (const [name, make, runs] of [
    ['memory', memoryStore, 250],
    ['SQLite', sqliteStore, 60],
  ] as const)
    it(`never shows: over ${name} it answers as one that keeps nothing`, async () => {
      const r = mulberry32(21);
      let same = 0;
      for (let run = 0; run < runs; run++) {
        const store = make();
        // Who may do what changes between reads as well.
        const barred = new Set<string>();
        const access: Access = {
          may: (key, ability, entity) => !barred.has(`${key} ${ability} ${entity}`),
        };
        const o = { schema, access, hash, now: () => 9, authentic: () => true };
        const [keeps, loads] = [
          new Engine({ ...o, store }),
          new Engine({ ...o, store: forgetful(store) }),
        ];
        const held = new Map<string, Rec>();
        for (let step = 0; step < 14; step++) {
          if (r() < 0.45) {
            // A record comes again at times, in the same append or a later one, and stays what it was.
            const came = gen
              .array(
                recordGen,
                5,
              )(r)
              .map((x) => held.get(x.id) ?? (r() < 0.2 ? shut(x) : x));
            for (const x of came) if (!held.has(x.id)) held.set(x.id, x);
            const now = came.map((x) => held.get(x.id) as Rec);
            await store.append(now);
            if (r() < 0.3) await store.append(now);
          }
          if (r() < 0.3) {
            const one = `${gen.pick(['ana', 'bina'])(r)} ${gen.pick(['read', 'write'])(r)} e:${gen.pick(['p1', 'p2', 'p3'])(r)}`;
            if (!barred.delete(one)) barred.add(one);
          }
          const drawn = readGen(r) as { args: object };
          const ask = { ...drawn, args: { ...drawn.args, ...(r() < 0.7 && { asHeld: true }) } };
          const key = gen.pick(['ana', 'bina'])(r);
          expect(await keeps.run(key, ask), JSON.stringify(ask)).toEqual(await loads.run(key, ask));
          same++;
        }
      }
      expect(same).toBe(runs * 14);
    });
});
