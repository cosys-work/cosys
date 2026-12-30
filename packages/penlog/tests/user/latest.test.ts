/** The current versions, awaited once or followed, over each place that keeps records. */
import { generateSigningKey, sha256Hex } from '@cosys/crypto';
import { versioned } from '@cosys/meta';
import { clientOf, defineSchema, Engine, Latest, memoryStore, type HasStore } from '@cosys/prismql';
import Database from 'better-sqlite3';
import { ledgerSql, sqlStore } from '@cosys/prismql';
import { describe, expect, it } from 'vitest';

import { memoryEngine, memoryVault, PenLog, signerOf } from '../../src/index.ts';

const signer = signerOf(generateSigningKey());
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
  note: {
    concept: { name: 'note', version: 1, metatype: 'organisational', archetype: 'categorical' },
    fields: { text: { type: 'string' } },
  },
});
const hash = (t: string): string => sha256Hex(new TextEncoder().encode(t));

/** A store that tells of no change, as one over SQL does not. */
const silent = (): HasStore => {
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
};

const PLACES: readonly [string, () => HasStore | Promise<HasStore>][] = [
  ['memory', memoryStore],
  ['SQL', silent],
  ['a plain log', () => PenLog.open({ engine: memoryEngine(), door: () => null })],
  [
    'a sealed log',
    () =>
      PenLog.open({
        ...{ engine: memoryEngine(), vault: memoryVault(), signer, door: () => null },
        content: (_c: string, x: unknown) => x,
      } as never) as Promise<HasStore>,
  ],
];

const open = async (make: () => HasStore | Promise<HasStore>) => {
  let t = 0;
  const access = { may: () => true };
  const o = { schema, access, hash, now: () => ++t, authentic: () => true };
  return clientOf(new Engine({ ...o, store: await make() }), signer.author);
};
type Db = Awaited<ReturnType<typeof open>>;

const save = async (db: Db, entity: string, goal: string): Promise<string> => {
  const made = await db.plan.create({ data: { entity, goal } });
  if (made.kind !== 'effect') throw new Error(made.kind);
  return made.record.id;
};
const goals = (x: Awaited<ReturnType<Db['plan']['latest']>>): string[] => {
  if (x.kind !== 'response') throw new Error(x.kind);
  return (x.value as readonly { readonly goal: string }[]).map((r) => r.goal).sort();
};
/** Waits until something holds, and fails if it never does. */
const until = async (holds: () => boolean): Promise<void> => {
  for (let i = 0; i < 400; i++) {
    if (holds()) return;
    await new Promise((go) => setTimeout(go, 2));
  }
  throw new Error('it never came to that');
};
const settle = (): Promise<void> => new Promise((go) => setTimeout(go, 25));

for (const [name, make] of PLACES)
  describe(`the latest versions, over ${name}`, () => {
    it('come once when awaited', async () => {
      const db = await open(make);
      const id = await save(db, 'e', 'walk');
      await db.plan.update({ where: { id }, data: { goal: 'run' } });
      expect(goals(await db.plan.latest())).toEqual(['run']);
      expect(goals(await db.plan.latest({ where: { goal: 'walk' } }))).toEqual([]);
      expect(await db.plan.latest()).toMatchObject({ standing: 'as-held' });
    });

    it('come again after each change, and no more once unsubscribed', async () => {
      const db = await open(make);
      const seen: string[][] = [];
      const { unsubscribe } = db.plan.latest().subscribe((x) => void seen.push(goals(x)));
      await until(() => seen.length === 1);
      const id = await save(db, 'e', 'walk');
      await until(() => seen.length === 2);
      await db.plan.update({ where: { id }, data: { goal: 'run' } });
      await until(() => seen.length === 3);
      expect(seen).toEqual([[], ['walk'], ['run']]);
      // Another concept changes nothing here.
      await db.note.create({ data: { entity: 'e', text: 'rain' } });
      await settle();
      unsubscribe();
      await save(db, 'f', 'swim');
      await settle();
      expect(seen).toHaveLength(3);
    });

    it('come in a loop, which passes over what is no longer the latest', async () => {
      const db = await open(make);
      let id = await save(db, 'e', '0');
      const seen: string[] = [];
      for await (const x of db.plan.latest()) {
        const [goal = ''] = goals(x);
        seen.push(goal);
        if (goal === '6') break;
        if (goal !== '0') continue;
        for (let n = 1; n <= 6; n++) {
          const next = await db.plan.update({ where: { id }, data: { goal: String(n) } });
          if (next.kind !== 'effect') throw new Error(next.kind);
          id = next.record.id;
        }
      }
      expect(seen[0]).toBe('0');
      expect(seen.at(-1)).toBe('6');
      expect(seen).toEqual([...new Set(seen)].sort());
      expect(seen.length).toBeLessThan(7);
    });
  });

describe('Latest', () => {
  it('reads nothing before it is asked, once for a promise, and tells of a failure', async () => {
    let [reads, watching] = [0, 0];
    const of = (read: () => Promise<number>) =>
      new Latest(read, () => {
        watching++;
        return () => void watching--;
      });
    const latest = of(async () => ++reads);
    expect([reads, watching]).toEqual([0, 0]);
    expect([await latest, await latest]).toEqual([1, 1]);
    const broken = of(() => Promise.reject(new Error('gone')));
    await expect(Promise.resolve(broken)).rejects.toThrow('gone');
    const why = await new Promise((error) => broken.subscribe({ error }));
    expect(why).toEqual(new Error('gone'));
    await expect(
      (async () => {
        for await (const x of broken) expect(x).toBeNull();
      })(),
    ).rejects.toThrow('gone');
    expect(watching).toBe(0);
  });

  it('is an observable to libraries, and only for a concept that has versions', async () => {
    const db = await open(memoryStore);
    const latest = db.plan.latest();
    const key = (Symbol as { observable?: symbol }).observable ?? '@@observable';
    const itself = (latest as unknown as Record<PropertyKey, () => unknown>)[key];
    expect(itself?.call(latest)).toBe(latest);
    // @ts-expect-error a note has no versions
    expect(db.note.latest).toBeUndefined();
  });
});
