/** The tables of versions say what the log says, whatever came, in any order. */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, sha256Hex } from '@cosys/crypto';
import { mulberry32, versioned } from '@cosys/meta';
import { clientOf, defineSchema, deletionRequest, Engine } from '@cosys/prismql';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';

import { memoryEngine, memoryRemote, memoryVault, PenLog, signerOf, type Draft } from '../../src/index.ts';
import { VersionedTables, type RowRunner, type VersionedTable } from '../../src/user/versioned.ts';

const folder = mkdtempSync(join(tmpdir(), 'versioned-'));
afterAll(() => rmSync(folder, { recursive: true }));

const runner =
  (db: Database.Database): RowRunner =>
  async (text, params) => {
    const s = db.prepare(text);
    if (s.reader) return s.all(...params) as Record<string, unknown>[];
    s.run(...params);
    return [];
  };
const signers = [signerOf(generateSigningKey()), signerOf(generateSigningKey())] as const;
const logOf = (who: 0 | 1 = 0, vault = memoryVault(), engine = memoryEngine()) =>
  PenLog.open({ engine, vault, signer: signers[who], door: () => null, content: (_c, x) => x });
type Open = Awaited<ReturnType<typeof logOf>>;

const columns = {
  ward: { path: 'at.ward', type: 'text' },
  beds: { path: 'beds', type: 'int' },
  cost: { path: 'cost', type: 'real' },
  is_open: { path: 'open', type: 'bool' },
  of: { path: '@ref.about', type: 'text' },
} as const;
const tables: Record<string, VersionedTable> = {
  visit: { concept: 'visit@1', columns, foundBy: [['ward', 'is_open']] },
  other: { concept: 'other@1', columns },
};
type Over = ReturnType<typeof over>;
const over = (log: Open, db = new Database(':memory:')) => ({
  db,
  t: new VersionedTables({ log, run: runner(db), tables }),
  ask: (text: string, ...given: unknown[]) =>
    db
      .prepare(text)
      .raw()
      .all(...given) as unknown[][],
});
const visit = (entity: string, stamp: number, ward: string, replaces: string[] = []): Draft => ({
  concept: 'visit@1',
  stamp,
  entity,
  refs: replaces.map((target) => ({ role: 'supersedes', target })),
  body: { at: { ward }, beds: stamp, cost: 0.5, open: stamp % 2 === 0 },
});
const THEN = 'stamp <= ? and (replaced_at is null or replaced_at > ?)';

describe('a table of versions', () => {
  it('gains a row by an update, and the past stays', async () => {
    const log = await logOf();
    const { t, ask } = over(log);
    const [first = ''] = await log.append([visit('v:1', 10, 'north')]);
    await t.follow();
    const [second] = await log.append([visit('v:1', 21, 'south', [first])]);
    await t.follow();
    expect(ask('select id, ward, beds, cost, is_open, "of" from visit')).toEqual([
      [second, 'south', 21, 0.5, 0, null],
    ]);
    expect(ask('select ward, replaced_at from visit_versions order by stamp')).toEqual([
      ['north', 21],
      ['south', null],
    ]);
    const at = (x: number) => ask(`select ward from visit_versions where ${THEN}`, x, x).flat();
    expect([9, 10, 20, 21].map(at)).toEqual([[], ['north'], ['north'], ['south']]);
    const plan = ask(
      "explain query plan select id from visit where ward = 'north' and is_open = 1",
    );
    expect(String(plan[0]?.[3])).toContain('visit_by_0');
  });

  it('forgets what was redacted, also while the program was away', async () => {
    const [vault, engine] = [memoryVault(), memoryEngine()];
    const file = join(folder, 'away.db');
    const holds = (text: string) =>
      readdirSync(folder).some((f) => readFileSync(join(folder, f)).includes(text));
    const log = await logOf(0, vault, engine);
    const [first = ''] = await log.append([visit('v:1', 1, 'north')]);
    const [second = ''] = await log.append([visit('v:1', 2, 'a-secret-ward', [first])]);
    const one = over(log, new Database(file));
    // A log that is opened again counts what it closed as one change. So it had counted one here too.
    await log.redact(await log.append([visit('v:2', 1, 'west')]), { stamp: 2 });
    await one.t.follow();
    expect(holds('a-secret-ward')).toBe(true);
    await log.redact([second], { stamp: 3 });
    one.db.close();
    const two = over(await logOf(0, vault, engine), new Database(file));
    await two.t.follow();
    expect(holds('a-secret-ward')).toBe(false);
    expect(two.ask('select id, doubted from visit')).toEqual([[first, 1]]);
    two.db.close();
  });

  it('drops what was deleted, once the request for it is held', async () => {
    const asked = 'deletion-request@1';
    const [mine, theirs, between] = [await logOf(0), await logOf(1), memoryRemote()];
    const db = new Database(':memory:');
    const visits = { visit: { concept: 'visit@1', columns: {}, endedBy: asked } };
    const t = new VersionedTables({ log: mine, run: runner(db), tables: visits });
    const inForce = async () => {
      await t.follow();
      return db.prepare('select id from visit order by stamp').pluck().all();
    };
    const ref = (role: string, target: string) => ({ role, target });
    const ids = await mine.append([
      visit('v:1', 1, 'a'),
      visit('v:1', 2, 'b'),
      visit('v:1', 7, 'c'),
    ]);
    const [first = '', second = '', third = ''] = ids;
    const ask = async (asks: string[]) => {
      const refs = asks.map((x) => ref('asks', x));
      const [id = ''] = await theirs.append([
        { concept: asked, stamp: 5, entity: 'v:1', refs, body: null },
      ]);
      return id;
    };
    const end = (id: string, request: string) => ({
      ...{ concept: 'visit@1', stamp: 9, entity: 'v:1', body: null },
      refs: [ref('retracts', id), ref('answers', request)],
    });
    const everything = await ask(['*']);
    // One that says both asks for nothing, and the third was made after the request for everything.
    const both = await ask(['*', second]);
    await mine.append([end(first, everything), end(second, both), end(third, everything)]);
    expect(await inForce()).toEqual(ids);
    await theirs.push(between);
    await mine.pull(between);
    expect(await inForce()).toEqual([second, third]);
  });

  it('is made again when it was made for other columns', async () => {
    const log = await logOf();
    await log.append([visit('v:1', 1, 'north')]);
    const { t, db, ask } = over(log);
    await t.follow();
    const stay = { stay: { concept: 'visit@1', columns: { ward: columns.ward } } };
    await new VersionedTables({ log, run: runner(db), tables: stay }).follow();
    expect(ask('select ward from stay')).toEqual([['north']]);
    expect(() => ask('select * from visit')).toThrow('no such table');
  });

  it('takes nothing of a step that failed, and all of it the next time', async () => {
    const log = await logOf();
    const db = new Database(':memory:');
    let fails = false;
    const run: RowRunner = (text, params) =>
      fails && text.startsWith('update penlog_at')
        ? Promise.reject(new Error('no disk'))
        : runner(db)(text, params);
    const t = new VersionedTables({ log, run, tables });
    await t.follow();
    await log.append([visit('v:1', 1, 'north')]);
    fails = true;
    await expect(t.follow()).rejects.toThrow('no disk');
    const count = () => db.prepare('select count(*) from visit').pluck().get();
    expect(count()).toBe(0);
    fails = false;
    await t.follow();
    expect(count()).toBe(1);
  });

  it('is refused when it cannot be', async () => {
    const log = await logOf();
    const of = (name: string, t: Partial<VersionedTable> = {}) =>
      new VersionedTables({
        log,
        run: async () => [],
        tables: { [name]: { concept: 'visit@1', columns, ...t } },
      });
    for (const name of ['', 'Visit', 'a b', 'x"y', 'sqlite_x', 'penlog_at', 'a_versions'])
      expect(() => of(name), name).toThrow();
    expect(() => of('visit', { columns: { stamp: { path: 'x', type: 'int' } } })).toThrow('stamp');
    expect(() => of('visit', { foundBy: [['nurse']] })).toThrow('nurse');
  });
});

it('says what the log says, whatever came', async () => {
  const next = mulberry32(11);
  const below = (n: number) => Math.floor(next() * n);
  const [replaced, doubts] = [new Set<string>(), new Set<string>()];
  for (let round = 0; round < 8; round++) {
    const logs = [await logOf(0), await logOf(1)] as const;
    const between = memoryRemote();
    // One follows after every step, and one now and then.
    const [each, late] = [logs.map((l) => over(l)), logs.map((l) => over(l))];
    const ids: { id: string; entity: string; who: number }[] = [];
    for (let stamp = 1; stamp <= 48; stamp++) {
      const who = below(2);
      const log = logs[who] as Open;
      const own = ids.filter((x) => x.who === who).map((x) => x.id);
      const what = below(10);
      if (what < 6) {
        const entity = `v:${below(4)}`;
        // Mostly of the same entity, and now and then of another or of the other concept.
        const near = ids.filter((x) => x.entity === entity || x.id.startsWith('0'));
        const old = Array.from({ length: near.length && below(3) }, () => near[below(near.length)]);
        const draft = visit(entity, stamp + below(60), ['north', 'south'][below(2)] as string, [
          ...new Set(old.map((x) => x?.id as string)),
        ]);
        const [id = ''] = await log.append([
          below(8) === 0 ? { ...draft, concept: 'other@1' } : draft,
        ]);
        ids.push({ id, entity, who });
      } else if (what === 6) {
        const one = own[below(own.length)];
        if (one !== undefined) await log.redact([one], { stamp }).catch(() => undefined);
      } else if (what === 7) {
        const keys = await log.keys(own).catch(() => new Map());
        await (logs[1 - who] as Open).accept(keys).catch(() => undefined);
      } else if (what === 8) await log.push(between);
      else await log.pull(between);
      for (const n of [0, 1] as const) {
        await each[n]?.t.follow();
        if (below(9) === 0) await late[n]?.t.follow();
      }
      if (stamp % 6 !== 0) continue;
      for (const n of [0, 1] as const) {
        const [mine, other] = [each[n], late[n]] as [Over, Over];
        await other.t.follow();
        for (const [name, { concept }] of Object.entries(tables)) {
          const all = `select id, entity, stamp, replaced_at, doubted, ward from ${name}_versions order by id`;
          expect(mine.ask(all)).toEqual(other.ask(all));
          const parts = await logs[n].parts([concept]);
          const open = parts.flatMap((p) => p.rows.map((at) => p.tile.record(at)));
          const shut = parts.flatMap((p) =>
            Object.values(p.closed ?? {}).flatMap((rows) =>
              (rows as number[]).map((at) => p.tile.record(at)),
            ),
          );
          const old = (rs: typeof open) =>
            rs.flatMap((r) =>
              r.refs
                .filter((x) => x.role === 'supersedes')
                .map((x) => [x.target, r.entity] as const),
            );
          const inForce = (rs: typeof open) =>
            rs
              .filter((r) => !old(rs).some(([id, entity]) => id === r.id && entity === r.entity))
              .map((r) => r.id)
              .sort();
          expect(mine.ask(`select id from ${name} order by id`).flat()).toEqual(inForce(open));
          const inDoubt = open
            .filter((r) => old(shut).some(([id]) => id === r.id))
            .map((r) => r.id);
          expect(
            mine.ask(`select id from ${name}_versions where doubted = 1 order by id`).flat(),
          ).toEqual(inDoubt.sort());
          inDoubt.forEach((id) => doubts.add(id));
          old(open).forEach(([id]) => replaced.add(id));
          for (const at of [0, 20, 40, 70, 200])
            expect(
              mine.ask(`select id from ${name}_versions where ${THEN} order by id`, at, at).flat(),
            ).toEqual(inForce(open.filter((r) => r.stamp <= at)));
        }
      }
    }
  }
  expect(replaced.size).toBeGreaterThan(50);
  expect(doubts.size).toBeGreaterThan(5);
});

/** Deletions too, in whatever order the request and what answers it came. PrismQL reads the log and never the tables. */
it('gives the records that PrismQL gives, with some of them deleted', async () => {
  const kept = versioned('categorical');
  const of = (name: string) =>
    ({ name, version: 1, metatype: 'organisational', archetype: kept }) as const;
  const schema = defineSchema({
    visit: {
      concept: of('visit'),
      fields: { ward: { type: 'string' } },
      delete: 'deletionRequest',
    },
    deletionRequest,
  });
  const asked = 'deletion-request@1';
  const visits = {
    visit: {
      concept: 'visit@1',
      columns: { ward: { path: 'ward', type: 'text' } },
      endedBy: asked,
    },
  } as const;
  const next = mulberry32(3);
  const below = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T | undefined => xs[below(xs.length)];
  let [ended, early] = [0, 0];
  for (let round = 0; round < 10; round++) {
    const logs = [await logOf(0), await logOf(1)] as const;
    const between = memoryRemote();
    const all = logs.map((log) => {
      const db = new Database(':memory:');
      const access = { may: () => true };
      const engine = new Engine({
        ...{ schema, store: log, access, now: () => 1000, authentic: () => true },
        hash: (t) => sha256Hex(new TextEncoder().encode(t)),
      });
      const t = new VersionedTables({ log, run: runner(db), tables: visits });
      return { db, t, prism: clientOf(engine, 'ana') };
    });
    const rows: { id: string; entity: string }[] = [];
    const requests: { id: string; entity: string }[] = [];
    const said: { id: string; who: number }[] = [];
    for (let stamp = 1; stamp <= 40; stamp++) {
      const who = below(2);
      const log = logs[who] as Open;
      const entity = `v:${below(3)}`;
      const near = <T extends { entity: string }>(xs: readonly T[]) =>
        pick(below(8) === 0 ? xs : xs.filter((x) => x.entity === entity));
      const add = async (concept: string, refs: Draft['refs'], body: unknown) => {
        const [id = ''] = await log.append([
          { concept, stamp: stamp + below(6), entity, refs, body },
        ]);
        said.push({ id, who });
        return { id, entity };
      };
      const what = below(12);
      if (what < 4) {
        const old = below(2) ? near(rows) : undefined;
        const refs = old ? [{ role: 'supersedes', target: old.id }] : [];
        rows.push(await add('visit@1', refs, { ward: `w${stamp}` }));
      } else if (what < 6) {
        const one = near(rows)?.id ?? 'none';
        const asks = [[one], ['*'], ['*', one]][below(3)] as string[];
        const refs = asks.map((target) => ({ role: 'asks', target }));
        requests.push(await add(asked, refs, { basis: 'legal', reason: 'asked' }));
      } else if (what < 8) {
        const [old, request] = [near(rows), near(requests)];
        if (old && request) {
          const refs = [
            { role: 'retracts', target: old.id },
            { role: 'answers', target: request.id },
          ];
          await add('visit@1', refs, null);
          const [held] = await log.scan({ ids: [request.id] });
          if (!held) early++;
        }
      } else if (what === 8) {
        const one = pick(said.filter((x) => x.who === who));
        if (one) await log.redact([one.id], { stamp }).catch(() => undefined);
      } else if (what === 9) await log.push(between);
      else await log.pull(between);
      for (const { db, t, prism } of all) {
        await t.follow();
        const found = await prism.visit.findMany({ asHeld: true });
        if (found.kind !== 'response') throw new Error(JSON.stringify(found));
        const ours = db.prepare('select id, ward from visit where doubted = 0 order by id').all();
        const theirs = found.value.map(({ id, ward }) => ({ id, ward }));
        expect(ours).toEqual(theirs.sort((a, b) => (a.id < b.id ? -1 : 1)));
        const gone = db
          .prepare("select count(*) from visit_replaced where request != ''")
          .pluck()
          .get();
        ended += Number(gone);
      }
    }
  }
  expect(ended).toBeGreaterThan(100);
  expect(early).toBeGreaterThan(3);
});
