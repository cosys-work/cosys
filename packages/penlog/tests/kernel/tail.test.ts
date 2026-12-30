import { gen, mulberry32, PenError, type Rec } from '@cosys/meta';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { engineSql, memoryEngine, sqlEngine, type Engine } from '../../src/kernel/engine.ts';
import { copyStore, Log, NOT_YET, NotYetError, type Place } from '../../src/kernel/log.ts';
import { orderOf, type Order } from '../../src/kernel/order.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';

const door = (): null => null;
const recordOf = (i: number, concept = 'a@1'): Rec => ({
  id: `r${i}`,
  concept,
  author: 'ana',
  stamp: i % 7,
  entity: `p/${i % 3}`,
  refs: i > 0 ? [{ role: 'after', target: `r${i - 1}` }] : [],
  body: { n: i },
});
const some = (n: number, from = 0): Rec[] =>
  Array.from({ length: n }, (_, i) => recordOf(from + i));
const idsOf = (rs: readonly Rec[]): string[] => rs.map((r) => r.id).sort();
const held = async (log: Log): Promise<string[]> => idsOf(await log.scan({}));
const text = (v: Uint8Array): unknown => JSON.parse(new TextDecoder().decode(v));

const copyOf = async (from: Engine): Promise<Engine> => {
  const to = memoryEngine();
  await copyStore(from, to);
  return to;
};
/** A store as PenLog left it before its writes had numbers. */
const unnumbered = async (from: Engine): Promise<Engine> => {
  const to = memoryEngine();
  await to.write((await from.range('')).filter(([k]) => !k.startsWith('n/')));
  return to;
};

describe('the tail', () => {
  it('names only what came since, and a second pull reads nothing', async () => {
    const [a, b] = [
      new Log({ engine: memoryEngine(), door }),
      new Log({ engine: memoryEngine(), door }),
    ];
    for (const r of some(20)) await a.append([r]);
    const source = a.served();
    const { taken, place } = await b.pull(source);
    expect([taken, place.again]).toEqual([20, []]);
    await a.append([recordOf(20)]);
    await a.cut('a@1');
    const tail = await source.since(place.of);
    expect([tail.names.length, tail.whole]).toEqual([1, false]);
    const next = await b.pull(source, place);
    expect(next.taken).toBe(1);
    expect((await source.since(next.place.of)).names).toEqual([]);
    expect(await held(b)).toEqual(await held(a));
  });

  it('misses nothing, whoever cuts, and whichever side is restored from a backup', async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = mulberry32(seed);
      const engines = [memoryEngine(), memoryEngine(), memoryEngine()];
      const logs = engines.map((engine) => new Log({ engine, door }));
      const backups = await Promise.all(engines.map(copyOf));
      const places = new Map<string, Place>();
      let made = 0;
      const pull = async (to: number, from: number): Promise<void> => {
        const way = `${from} to ${to}`;
        const [mine, theirs] = [logs[to] as Log, logs[from] as Log];
        const had = new Set(await held(theirs));
        // Kept as an app would keep it.
        const kept = JSON.parse(JSON.stringify(places.get(way) ?? null)) as Place | null;
        const { refused, place } = await mine.pull(theirs.served(), kept ?? undefined);
        expect(refused).toEqual([]);
        places.set(way, place);
        const now = new Set(await held(mine));
        expect([seed, orderOf(now, had)]).toEqual([
          seed,
          now.size === had.size ? 'same' : 'contains',
        ]);
      };
      for (let step = 0; step < 40; step++) {
        const i = gen.int(0, 2)(r);
        const log = logs[i] as Log;
        const what = r();
        if (what < 0.35) await log.append(some(gen.int(1, 3)(r), (made += 3)));
        else if (what < 0.75) await pull(i, (i + gen.int(1, 2)(r)) % 3);
        else if (what < 0.85) await log.cut('a@1');
        else if (what < 0.93) backups[i] = await copyOf(engines[i] as Engine);
        else {
          engines[i] = await copyOf(backups[i] as Engine);
          logs[i] = new Log({ engine: engines[i] as Engine, door });
        }
      }
    }
  });

  it('asks again for what was refused or could not be read yet', async () => {
    const [a, engine] = [new Log({ engine: memoryEngine(), door }), memoryEngine()];
    let allowed = false;
    const b = new Log({ engine, door: () => (allowed ? null : 'not yet') });
    await a.append(some(2));
    const source = a.served();
    const away = { ...source, get: async () => null };
    const first = await b.pull(away);
    expect([first.taken, first.refused, first.place.again.length]).toEqual([0, [], 1]);
    const second = await b.pull(source, first.place);
    expect([second.taken, second.refused.length, second.place.again.length]).toEqual([0, 1, 1]);
    allowed = true;
    const third = await b.pull(source, second.place);
    expect([third.taken, third.place.again]).toEqual([2, []]);
  });

  it('covers a log that was written before its writes had numbers', async () => {
    const old = memoryEngine();
    const before = new Log({ engine: old, door });
    for (const r of some(5)) await before.append([r]);
    await before.cut('a@1');
    const log = new Log({ engine: await unnumbered(old), door });
    expect(await log.point()).toBeNull();
    const b = new Log({ engine: memoryEngine(), door });
    const { place } = await b.pull(log.served());
    expect(await held(b)).toEqual(idsOf(some(5)));
    await log.append([recordOf(5)]);
    expect((await b.pull(log.served(), place)).taken).toBe(1);
    const past = await log.asOf(await log.point());
    expect(idsOf(await past.scan({}))).toEqual(idsOf(some(6)));
  });

  it('has numbers without gaps when several programs write to one store', async () => {
    const db = new Database(':memory:');
    for (const s of engineSql('sqlite')) db.exec(s);
    const engine = sqlEngine({
      dialect: 'sqlite',
      run: async (sql, params) => {
        const s = db.prepare(sql);
        return s.reader ? (s.all(...params) as Record<string, unknown>[]) : (s.run(...params), []);
      },
    });
    const logs = [0, 1, 2].map(() => new Log({ engine, door }));
    for (let round = 0; round < 4; round++)
      await Promise.all(logs.map((l, i) => l.append([recordOf(round * 3 + i)])));
    const numbers = (await engine.range('n/')).map(([k]) => Number(k.slice(2)));
    expect(numbers.sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect((await logs[0]?.point())?.startsWith('12.')).toBe(true);
  });
});

describe('a snapshot', () => {
  it('reads as the log did at its point, whatever was written and cut since', async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = mulberry32(seed);
      const engine = memoryEngine();
      const log = new Log({ engine, door });
      const other = new Log({ engine: memoryEngine(), door });
      const then: [string | null, string[]][] = [[null, []]];
      for (let step = 0; step < 15; step++) {
        const what = r();
        if (what < 0.5) await log.append(some(3, gen.int(0, 30)(r)));
        else if (what < 0.7) {
          await other.append(some(4, gen.int(0, 30)(r)));
          await log.pull(other.served());
        } else await log.cut('a@1');
        then.push([await log.point(), await held(log)]);
      }
      const same = new Log({ engine: await copyOf(engine), door });
      for (const [point, ids] of then) {
        const past = await same.asOf(point);
        expect(idsOf(await past.scan({}))).toEqual(ids);
        expect([...(await past.ids())].sort()).toEqual(ids);
        const some = await past.scan({ ids: ['r3', 'r9'] });
        expect(idsOf(some)).toEqual(['r3', 'r9'].filter((id) => ids.includes(id)));
        const about = (await past.scan({ entities: ['p/1'] })).map((x) => x.id).sort();
        expect(about).toEqual(ids.filter((id) => Number(id.slice(1)) % 3 === 1));
      }
    }
  });

  it('is read from the large tiles of a later cut when they hold nothing newer', async () => {
    const log = new Log({ engine: memoryEngine(), door });
    for (const r of some(8)) await log.append([r]);
    const point = await log.snapshot('week 1');
    expect(await (await log.asOf(point)).parts()).toHaveLength(8);
    await log.cut('a@1');
    expect(await (await log.asOf(point)).parts()).toHaveLength(1);
    await log.append([recordOf(8)]);
    await log.append([recordOf(9)]);
    await log.cut('a@1');
    const past = await log.asOf(point);
    expect(await past.parts()).toHaveLength(1);
    expect(idsOf(await past.scan({}))).toEqual(idsOf(some(8)));
  });

  it('has its name for good, and belongs to its own log', async () => {
    const [a, b] = [
      new Log({ engine: memoryEngine(), door }),
      new Log({ engine: memoryEngine(), door }),
    ];
    const empty = await a.snapshot('start');
    await a.append(some(1));
    await b.append(some(1));
    await expect(a.snapshot('start')).rejects.toThrow(PenError);
    const point = await a.snapshot('सुरु/1');
    expect(await a.snapshots()).toEqual(
      new Map([
        ['start', empty],
        ['सुरु/1', point],
      ]),
    );
    expect(empty).toBeNull();
    for (const wrong of [point, '2.x', 'x', ''])
      await expect(b.asOf(wrong)).rejects.toThrow(PenError);
  });

  it('stands to another by what it contains, on any two devices', async () => {
    const [a, b] = [
      new Log({ engine: memoryEngine(), door }),
      new Log({ engine: memoryEngine(), door }),
    ];
    const now = async (log: Log) => (await log.asOf(await log.point())).ids();
    await a.append(some(3));
    await b.pull(a.served());
    const both = await now(a);
    expect(orderOf(both, await now(b))).toBe('same');
    await a.append([recordOf(3)]);
    await b.append([recordOf(4)]);
    expect(orderOf(await now(a), both)).toBe('contains');
    expect(orderOf(await now(a), await now(b))).toBe('apart');
    // Their union is the least that contains both, and a pull is that union.
    const union = new Set([...(await now(a)), ...(await now(b))]);
    await b.pull(a.served());
    expect(orderOf(await now(b), union)).toBe('same');
    expect(orderOf(await now(a), await now(b))).toBe('within');
  });

  it('is closed by a redaction made after it, and opened by a key that came after it', async () => {
    const opened = (engine: Engine, seed: number) =>
      SealedLog.open({
        content: anything,
        engine,
        vault: memoryVault(),
        door,
        signer: signerOf(new Uint8Array(32).fill(seed)),
      });
    const [engine, a] = [memoryEngine(), await opened(memoryEngine(), 1)];
    const b = await opened(engine, 2);
    const ids = await a.append(
      [1, 2].map((n) => ({ concept: 'a@1', stamp: n, entity: 'p', refs: [], body: { n } })),
    );
    const { place } = await b.pull(a.served());
    const point = await b.snapshot('before the keys');
    const past = await b.asOf(point);
    const read = async () =>
      (await past.parts()).flatMap((p) => p.rows.map((at) => p.tile.ids[at]));
    expect(await read()).toEqual([]);
    await b.accept(await a.keys(ids));
    expect(text((await engine.range('n/')).at(-1)?.[1] as Uint8Array)).toMatchObject({
      keys: [...ids].sort(),
    });
    expect((await read()).sort()).toEqual([...ids].sort());
    await a.redact(ids.slice(0, 1), { stamp: 3 });
    await b.pull(a.served(), place);
    expect(await read()).toEqual(ids.slice(1));
    expect((await past.ids()).size).toBe(2);
  });
});

it('orders sets by what they contain', () => {
  const back: Record<Order, Order> = {
    same: 'same',
    contains: 'within',
    within: 'contains',
    apart: 'apart',
  };
  const all = Array.from(
    { length: 16 },
    (_, bits) => new Set([0, 1, 2, 3].filter((i) => bits & (1 << i))),
  );
  const over = (a: ReadonlySet<number>, b: ReadonlySet<number>) =>
    ['same', 'contains'].includes(orderOf(a, b));
  for (const a of all)
    for (const b of all) {
      expect(orderOf(b, a)).toBe(back[orderOf(a, b)]);
      expect(orderOf(a, b) === 'same').toBe(a === b);
      const union = new Set([...a, ...b]);
      expect(over(union, a) && over(union, b)).toBe(true);
      for (const c of all) {
        if (over(a, b) && over(b, c)) expect(over(a, c)).toBe(true);
        if (over(c, a) && over(c, b)) expect(over(c, union)).toBe(true);
      }
    }
});

describe('a door that says not yet', () => {
  const NOTE = 'note@1';
  const GRANT = 'grant@1';
  /** A note waits for a grant, and nothing by mallory is ever let in. */
  const waitingLog = (): { log: Log; granted: Set<string> } => {
    const granted = new Set<string>();
    const log = new Log({
      engine: memoryEngine(),
      door: (r) => {
        if (r.author === 'mallory') return 'not on the roll';
        return r.concept !== NOTE || granted.has(r.author) ? null : NOT_YET;
      },
    });
    return { log, granted };
  };
  const rec = (id: string, concept: string, author: string): Rec => ({
    id,
    concept,
    author,
    entity: 'e',
    stamp: 1,
    refs: [],
    body: {},
  });

  it('has a tile wait, and takes it once the grant is there', async () => {
    const remote = memoryRemote();
    const from = new Log({ engine: memoryEngine(), door: () => null });
    await from.append([rec('n1', NOTE, 'ana')]);
    await from.push(remote);
    for (const source of [remote, from.served()]) {
      const { log, granted } = waitingLog();
      const first = await log.pull(source);
      expect(first).toMatchObject({ taken: 0, refused: [] });
      expect(first.waiting).toHaveLength(1);
      expect(first.place.again).toEqual(first.waiting);
      expect(await log.scan({})).toEqual([]);

      granted.add('ana');
      // Nothing is new at the source, and the tile that waited is asked for again.
      const second = await log.pull(source, first.place);
      expect(second).toMatchObject({ taken: 1, refused: [], waiting: [] });
      expect(second.place.again).toEqual([]);
    }
  });

  it('refuses a tile for good when one of its records never may come in', async () => {
    const from = new Log({ engine: memoryEngine(), door: () => null });
    await from.append([rec('n1', NOTE, 'ana'), rec('n2', NOTE, 'mallory')]);
    const { log } = waitingLog();
    const pulled = await log.pull(from.served());
    expect(pulled.waiting).toEqual([]);
    expect(pulled.refused.map((r) => r.why)).toEqual([
      'n2 is refused at the door: not on the roll',
    ]);
  });

  it('tells a writer which it was', async () => {
    const { log } = waitingLog();
    await expect(log.append([rec('n1', NOTE, 'ana')])).rejects.toThrow(NotYetError);
    await expect(log.append([rec('n2', GRANT, 'mallory')])).rejects.not.toThrow(NotYetError);
    expect(await log.scan({})).toEqual([]);
  });
});
