import { CBOR, type CborArray, type CborObject } from '@cosys/cbor';
import { gen, mulberry32, PenError, type Rec } from '@cosys/meta';
import { memoryStore } from '@cosys/prismql';
import { storeLaws } from '@cosys/prismql/testing';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { engineLaws, remoteLaws } from '../../src/testing.ts';
import { engineSql, kvEngine, memoryEngine, sqlEngine, type Engine } from '../../src/kernel/engine.ts';
import { copyStore, Log } from '../../src/kernel/log.ts';
import { couchRemote, encrypted, memoryRemote, s3Remote, type Fetch, type Remote } from '../../src/kernel/remote.ts';
import { decodeTile, encodeTile, normal, textOf, TileError, type Shape } from '../../src/kernel/tile.ts';

function sqlite(db = new Database(':memory:')): Engine {
  for (const s of engineSql('sqlite')) db.exec(s);
  return sqlEngine({
    dialect: 'sqlite',
    run: async (text, params) => {
      const s = db.prepare(text);
      return s.reader ? (s.all(...params) as Record<string, unknown>[]) : (s.run(...params), []);
    },
  });
}

/** An ordered store in the manner of RocksDB: puts overwrite, so only `kvEngine` holds the pen rule. */
function ordered(): Engine {
  const map = new Map<string, Uint8Array>();
  return kvEngine({
    getMany: async (keys) => keys.map((k) => map.get(k)),
    async *entries({ gte, lt }) {
      for (const k of [...map.keys()].sort())
        if (k >= gte && k < lt) yield [k, map.get(k) as Uint8Array] as const;
    },
    putAll: async (entries) => entries.forEach(([k, v]) => map.set(k, v)),
  });
}

const engines: Record<string, () => Engine> = { memory: memoryEngine, sqlite, ordered };

const SHAPE: Shape = {
  n: 'int',
  'deep.x': 'real',
  name: 'text',
  on: 'bool',
  v: { cells: 'f32', size: 3 },
};
const shapes = { 'a@1': SHAPE };
const door = (): null => null;

/** Bodies that fit the shape, nearly fit it, and do not fit it at all. */
const bodyOf = (r: () => number): unknown =>
  gen.pick<unknown>([
    { n: 1, deep: { x: 0.5, y: [1] }, name: 'नमस्ते', on: true, v: [0.5, 1, -2] },
    { v: [0.1, 0, 0], n: 1.5, deep: 3, name: null, on: 'yes' },
    { v: [1, 2], z: { b: 1, a: 2 }, n: 2 ** 53 },
    { v: [1, 'x', 3], deep: { x: { x: 1 } }, 'deep.x': 7, name: '\ud800' },
    JSON.parse('{"__proto__":{"n":1},"n":-7,"deep":{"x":1e300}}'),
    null,
    'text',
    [1, { n: 2 }],
    { n: gen.int(-5, 5)(r), deep: { x: r() } },
  ])(r);

const recordOf = (i: number, concept = 'a@1'): Rec => {
  const r = mulberry32(i + 1);
  return {
    id: `r${i}`,
    concept,
    author: gen.pick(['ana', 'bina'])(r),
    stamp: gen.int(0, 50)(r),
    entity: gen.pick(['p/1', 'p%2F1', 'p'])(r),
    refs: gen.array(
      (q) => ({ role: gen.pick(['x', 'x/y'])(q), target: `r${gen.int(0, 9)(q)}` }),
      2,
    )(r),
    body: bodyOf(r),
  };
};
const some = (n: number, from = 0): Rec[] =>
  Array.from({ length: n }, (_, i) => recordOf(from + i));
const sorted = (rs: readonly Rec[]): string[] => rs.map(textOf).sort();

describe('engines', () => {
  for (const [name, open] of Object.entries(engines)) {
    it(`${name} keeps the engine laws`, () => engineLaws(async () => open()));
    it(`a log on ${name} keeps PrismQL's store laws`, () =>
      storeLaws(async () => new Log({ engine: open(), door }), { runs: 15 }));
  }

  it('the SQLite file refuses a change, whoever sends it', async () => {
    const db = new Database(':memory:');
    const engine = sqlite(db);
    await engine.write([['k', Uint8Array.of(1)]]);
    for (const s of [
      `update pen set v = x'00'`,
      `delete from pen`,
      `insert or replace into pen values ('k', x'00')`,
    ])
      expect(() => db.exec(s)).toThrow(/pen/);
    expect(await engine.read(['k'])).toEqual([Buffer.of(1)]);
  });
});

describe('tiles', () => {
  it('give back every record exactly, whatever the shape', () => {
    const records = some(200);
    for (const shape of [{}, SHAPE]) {
      const tile = decodeTile(encodeTile(records, shape).bytes);
      const back = Array.from({ length: tile.count }, (_, at) => tile.record(at));
      expect(sorted(back)).toEqual(sorted(records));
      // One spelling of a body whatever its layout, as `PenLog` compares them.
      for (const r of back) expect(JSON.stringify(r.body)).toBe(JSON.stringify(normal(r).body));
    }
  });

  it('hold bytes as bytes, and give back the text that a body has for them', () => {
    const texts = [
      '',
      'AA==',
      'AB==',
      'AAA=',
      'AAB=',
      'AAAA',
      'A',
      'A===',
      '=AAA',
      'नमस्ते',
      '00',
      '0F',
      '0f0',
    ];
    const records = texts.flatMap((x, i) =>
      ['@sealed', 'key', 'signature'].map((k) => ({
        ...recordOf(0),
        id: `${k}${i}`,
        body: { [k]: x, z: [i] },
      })),
    );
    const tile = decodeTile(encodeTile(records).bytes);
    const back = tile.ids.map((_, at) => tile.record(at));
    expect(sorted(back)).toEqual(sorted(records));
    const packed = (path: string): string[] =>
      tile.ids
        .flatMap((_, at) => (tile.bytes(path, at) ? [String(tile.value(path, at))] : []))
        .sort();
    // Only what is the one way to write some bytes: `AB==` has bits that would be lost.
    expect(packed('signature')).toEqual(['', 'AA==', 'AAA=', 'AAAA']);
    expect(packed('key')).toEqual(['', '00']);
  });

  it('are refused when a column is there twice, or its value is also in the rest', () => {
    const { bytes } = encodeTile([{ ...recordOf(0), body: { key: '00' } }]);
    const parts = (CBOR.decode(bytes) as CborArray).toArray();
    const made = (at: number, part: CborObject): Uint8Array =>
      parts.reduce<CborArray>((out, x, i) => out.add(i === at ? part : x), CBOR.Array()).encode();
    const [column] = (parts[8] as CborArray).toArray() as [CborObject];
    const twice = made(8, CBOR.Array().add(column).add(column));
    expect(() => decodeTile(twice)).toThrow(TileError);
    const both = decodeTile(made(9, CBOR.String('[{"key":"01"}]')));
    expect(() => both.record(0)).toThrow(TileError);
    expect(decodeTile(made(8, CBOR.Array().add(column))).body(0)).toEqual({ key: '00' });
  });

  it('are the same bytes for the same records in any order', () => {
    const records = some(50);
    expect(encodeTile([...records].reverse(), SHAPE).id).toBe(encodeTile(records, SHAPE).id);
  });

  it('are smaller when numbers have a column', () => {
    const records = some(300).map((r, i) => ({
      ...r,
      body: { v: [i / 2, 1 / 3, 0.1].map(Math.fround) },
    }));
    expect(encodeTile(records, SHAPE).bytes.length).toBeLessThan(encodeTile(records).bytes.length);
  });

  it('refuse altered bytes, and never fail in another way', () => {
    const { id, bytes } = encodeTile(some(12), SHAPE);
    const r = mulberry32(3);
    for (let i = 0; i < 400; i++) {
      const bad = bytes.slice();
      const at = gen.int(0, bad.length - 1)(r);
      bad[at] = (bad[at] as number) ^ gen.int(1, 255)(r);
      expect(() => decodeTile(bad, id)).toThrow(TileError);
      try {
        const t = decodeTile(bad);
        for (let k = 0; k < t.count; k++) t.record(k);
      } catch (e) {
        expect(e).toBeInstanceOf(TileError);
      }
    }
  });
});

describe('the log', () => {
  const fill = async (log: Log, records: readonly Rec[], size: number): Promise<void> => {
    for (let i = 0; i < records.length; i += size) await log.append(records.slice(i, i + size));
  };

  it('answers the same after a cut, and reads fewer tiles', async () => {
    const records = some(120);
    const log = new Log({ engine: sqlite(), door, shapes });
    await fill(log, records, 5);
    const scans = [{}, { entities: ['p/1'] }, { targets: ['r3'] }, { ids: ['r7'] }] as const;
    const before = await Promise.all(scans.map((s) => log.scan(s).then(sorted)));
    expect(await log.parts(['a@1'])).toHaveLength(24);
    await log.cut('a@1');
    await log.cut('a@1');
    expect(await log.parts(['a@1'])).toHaveLength(1);
    expect(await Promise.all(scans.map((s) => log.scan(s).then(sorted)))).toEqual(before);
    expect(before[0]).toEqual(sorted(records));
  });

  it('finds the records of no entity, for which it keeps no entry', async () => {
    const engine = memoryEngine();
    const log = new Log({ engine, door });
    const records = some(60).map((x, i) => (i % 3 === 0 ? { ...x, entity: '' } : x));
    await fill(log, records, 7);
    expect(await engine.range('e//')).toEqual([]);
    expect(await engine.range('e/')).toHaveLength(40);
    for (const concepts of [undefined, ['a@1']])
      for (const entities of [[''], ['', 'p/1']])
        expect(sorted(await log.scan({ entities, ...(concepts && { concepts }) }))).toEqual(
          sorted(
            records.filter(
              (x) => entities.includes(x.entity) && (!concepts || concepts.includes(x.concept)),
            ),
          ),
        );
    expect(await log.partsAbout('a@1', [''])).toBeNull();
  });

  it('packs a large log some at a time, so that no one write holds all of it', async () => {
    const inner = memoryEngine();
    const sizes: number[] = [];
    const engine: Engine = {
      ...inner,
      write: (entries) => {
        sizes.push(entries.reduce((n, [, v]) => n + v.length, 0));
        return inner.write(entries);
      },
    };
    const log = new Log({ engine, door });
    const long = 'x'.repeat(300_000);
    const one = some(1)[0] as Rec;
    const records = Array.from({ length: 150 }, (_, i) => ({
      ...one,
      id: `big${String(i).padStart(3, '0')}`,
      concept: 'a@1',
      stamp: i,
      refs: [],
      body: { long },
    }));
    await fill(log, records, 1);
    sizes.length = 0;
    await log.cut('a@1');
    expect(sizes.length).toBe(2);
    expect(Math.max(...sizes)).toBeLessThan(40 << 20);
    expect((await log.parts(['a@1'])).length).toBeLessThan(60);
    expect(sorted(await log.scan({}))).toEqual(sorted(records));
  }, 30_000);

  it('gives what a filter gives when it skips tiles by range', async () => {
    const records = some(200).map((r, i) => ({ ...r, stamp: i, body: { n: i, deep: { x: -i } } }));
    const log = new Log({ engine: memoryEngine(), door, shapes });
    await fill(log, records, 10);
    expect(await log.parts(undefined, { '@stamp': [35, 52] })).toHaveLength(3);
    expect(await log.parts(undefined, { n: [null, 5], 'deep.x': [-3, null] })).toHaveLength(1);
    const got = await log.scan({ ranges: { '@stamp': [35, 52], n: [40, null] } });
    expect(got.map((r) => r.stamp).sort()).toEqual(records.slice(40, 53).map((r) => r.stamp));
  });

  it('writes nothing when the door refuses one record', async () => {
    const log = new Log({ engine: memoryEngine(), door: (r) => (r.id === 'r3' ? 'no' : null) });
    await expect(log.append(some(5))).rejects.toThrow('r3 is refused at the door: no');
    expect(await log.scan({})).toEqual([]);
  });

  it('writes together what is given at the same time, and each call still fails alone', async () => {
    let writes = 0;
    const inner = memoryEngine();
    const engine: Engine = {
      ...inner,
      write: async (entries) => {
        writes++;
        await new Promise((go) => setTimeout(go, 1));
        return inner.write(entries);
      },
    };
    const log = new Log({ engine, door: (r) => (r.id === 'r9' ? 'no' : null) });
    const forged = { ...recordOf(3), body: 'forged' };
    const calls = [
      ...Array.from({ length: 8 }, (_, i) => log.append([recordOf(i)])),
      log.append([recordOf(20), forged]),
      log.append([recordOf(9)]),
      log.append([recordOf(4)]),
    ];
    const ended = await Promise.allSettled(calls);
    expect(ended.flatMap((x, i) => (x.status === 'rejected' ? [i] : []))).toEqual([8, 9]);
    expect(sorted(await log.scan({}))).toEqual(sorted(some(8)));
    expect(writes).toBe(1);
    // One that comes while another is written waits for the next round.
    const first = log.append([recordOf(10)]);
    await new Promise((go) => setTimeout(go));
    await Promise.all([first, log.append([recordOf(11)]), log.append([recordOf(12)])]);
    expect(writes).toBe(3);
    // When the store fails, every call of the round hears of it, and the next one is not stuck.
    const broken = { ...inner, write: () => Promise.reject(new Error('disk full')) };
    const failing = new Log({ engine: broken, door });
    for (const x of await Promise.allSettled([30, 31].map((i) => failing.append([recordOf(i)]))))
      expect(x).toMatchObject({ status: 'rejected', reason: { message: 'disk full' } });
    await expect(failing.append([recordOf(32)])).rejects.toThrow('disk full');
  });

  it('is copied whole to another engine, also after a copy that was cut short', async () => {
    const from = memoryEngine();
    const log = new Log({ engine: from, door, shapes });
    for (let i = 0; i < 12; i++) await log.append(some(9, i * 7));
    await log.cut('a@1');
    const to = sqlite(new Database(':memory:'));
    let left = 5;
    const failing: Engine = {
      ...to,
      write: async (entries) => {
        if (left-- === 0) throw new Error('power cut');
        return to.write(entries);
      },
    };
    await expect(copyStore(from, failing)).rejects.toThrow('power cut');
    expect((await copyStore(from, to)).copied).toBeGreaterThan(0);
    expect(await copyStore(from, to)).toEqual({ copied: 0 });
    const copy = new Log({ engine: to, door, shapes });
    expect(sorted(await copy.scan({}))).toEqual(sorted(await log.scan({})));
    expect((await copy.parts(['a@1'])).map((p) => p.tile.id)).toEqual(
      (await log.parts(['a@1'])).map((p) => p.tile.id),
    );
    expect(sorted(await copy.scan({ entities: ['p'] }))).toEqual(
      sorted(await log.scan({ entities: ['p'] })),
    );
    const other = memoryEngine();
    const [[key] = ['']] = await from.range('m/');
    await other.write([[key, Uint8Array.of(1)]]);
    await expect(copyStore(from, other)).rejects.toThrow(PenError);
  });

  it('gives one record one home when two programs write at once', async () => {
    const db = new Database(':memory:');
    const engine = sqlite(db);
    const logs = [0, 1, 2].map(() => new Log({ engine, door, shapes }));
    await Promise.all(logs.map((l, i) => l.append(some(20, i * 5))));
    await Promise.all(logs.map((l) => l.cut('a@1')));
    const rows = (await (logs[0] as Log).parts()).flatMap((p) =>
      p.rows.map((at) => p.tile.ids[at]),
    );
    expect(rows.sort()).toEqual(
      some(30)
        .map((r) => r.id)
        .sort(),
    );
    await expect(logs[1]?.append([{ ...recordOf(0), body: 'forged' }])).rejects.toThrow(PenError);
  });
});

describe('sharing', () => {
  const key = new Uint8Array(32).fill(5);
  const kinds: Record<string, () => Remote> = {
    plain: memoryRemote,
    encrypted: () => encrypted(memoryRemote(), key),
  };
  for (const [name, open] of Object.entries(kinds)) {
    it(`${name} remotes keep the remote laws`, () => remoteLaws(open()));

    it(`devices converge through ${name} remotes, in any order and however they cut`, async () => {
      for (let seed = 1; seed <= 25; seed++) {
        const r = mulberry32(seed);
        const remote = open();
        const devices = Array.from(
          { length: 3 },
          (_, i) => new Log({ engine: memoryEngine(), door, shapes: i === 1 ? {} : shapes }),
        );
        const model = memoryStore();
        for (let step = 0; step < 25; step++) {
          const d = gen.pick(devices)(r);
          const what = r();
          if (what < 0.4) {
            const records = gen.array((q) => recordOf(gen.int(0, 40)(q)), 6)(r);
            await d.append(records);
            await model.append(records);
          } else if (what < 0.6) await d.cut('a@1');
          else if (what < 0.8) await d.push(remote);
          else expect((await d.pull(remote)).refused).toEqual([]);
        }
        for (const d of devices) await d.push(remote);
        for (const d of devices) await d.pull(remote);
        const want = sorted(await model.scan({}));
        for (const d of devices) {
          expect(sorted(await d.scan({}))).toEqual(want);
          const ids = (await d.parts()).flatMap((p) => p.rows.map((at) => p.tile.ids[at]));
          expect(new Set(ids).size).toBe(ids.length);
          expect(await d.pull(remote)).toMatchObject({ taken: 0, refused: [] });
        }
      }
    });
  }

  it('counts what it took from tiles fetched side by side', async () => {
    const remote = memoryRemote();
    const [a, b] = [0, 1].map(() => new Log({ engine: memoryEngine(), door })) as [Log, Log];
    for (const r of some(20)) await a.append([r]);
    await a.push(remote);
    expect(await b.pull(remote)).toMatchObject({ taken: 20, refused: [] });
  });

  it('takes what arrives together in one write, and each tile alone', async () => {
    const remote = memoryRemote();
    const put = async (rs: Rec[]) => {
      const { id, bytes } = encodeTile(rs);
      await remote.put(id, bytes);
      return id;
    };
    // Taken last, since the newest come first: it says otherwise about a record of the next.
    const forged = await put([{ ...recordOf(2), body: 'forged' }, recordOf(3)]);
    await put([recordOf(1), recordOf(2)]);
    // Shares a record with the one before.
    await put([recordOf(0), recordOf(1)]);
    await put([recordOf(4)]);
    const engine = memoryEngine();
    let writes = 0;
    const log = new Log({
      engine: { ...engine, write: (e) => (writes++, engine.write(e)) },
      door,
    });
    const { taken, refused } = await log.pull(remote);
    expect(refused.map((x) => x.name)).toEqual([forged]);
    expect({ taken, writes }).toEqual({ taken: 4, writes: 1 });
    expect(sorted(await log.scan({}))).toEqual(sorted([0, 1, 2, 4].map((i) => recordOf(i))));
    expect((await log.parts()).flatMap(({ rows }) => rows)).toHaveLength(4);
  });

  it('does not send a cut whose parts were sent', async () => {
    const remote = memoryRemote();
    const log = new Log({ engine: memoryEngine(), door });
    for (const r of some(6)) await log.append([r]);
    expect(await log.push(remote)).toEqual({ sent: 6 });
    await log.cut('a@1');
    expect(await log.push(remote)).toEqual({ sent: 0 });
  });

  it('refuses a tile the door refuses, that conflicts, or that is not the one named', async () => {
    const tiles = {
      door: encodeTile([recordOf(1), { ...recordOf(2), author: 'mallory' }]),
      conflict: encodeTile([recordOf(3), { ...recordOf(0), body: 'forged' }]),
      good: encodeTile([recordOf(4)]),
    };
    const names = { [tiles.door.id]: tiles.door.bytes, [tiles.conflict.id]: tiles.conflict.bytes };
    const swapped = '0'.repeat(64);
    const held: Record<string, Uint8Array> = {
      ...names,
      [swapped]: tiles.good.bytes,
      ['1'.repeat(64)]: Uint8Array.of(1),
    };
    const { since: _, ...listed } = memoryRemote();
    const remote: Remote = {
      ...listed,
      list: async () => Object.keys(held),
      get: async (n) => held[n] ?? null,
    };
    const log = new Log({
      engine: memoryEngine(),
      door: (r) => (r.author === 'mallory' ? 'not on the roll' : null),
    });
    await log.append([recordOf(0)]);
    const { taken, refused } = await log.pull(remote);
    expect(taken).toBe(0);
    expect(refused).toHaveLength(4);
    expect(sorted(await log.scan({}))).toEqual(sorted([recordOf(0)]));
  });

  it('ends a record only at a request, whether that was written here or sent', async () => {
    const [first, ask] = [recordOf(1), recordOf(2)];
    const end = (...roles: string[]): Rec => ({
      ...recordOf(3),
      refs: roles.map((role) => ({ role, target: role === 'answers' ? ask.id : first.id })),
      body: null,
    });
    const refused = [
      end('retracts'),
      end('retracts', 'answers', 'answers'),
      end('retracts', 'retracts', 'answers'),
    ];
    for (const bad of refused) {
      const log = new Log({ engine: memoryEngine(), door });
      await expect(log.append([first, ask, bad])).rejects.toThrow('one request');
      expect(await log.scan({})).toEqual([]);
      const { id, bytes } = encodeTile([first, ask, bad]);
      const { since: _, ...listed } = memoryRemote();
      const remote: Remote = { ...listed, list: async () => [id], get: async () => bytes };
      expect(await log.pull(remote)).toMatchObject({ taken: 0, refused: [expect.anything()] });
    }
    const log = new Log({ engine: memoryEngine(), door });
    // The request may still be on its way, and a grant is withdrawn without one.
    await log.append([first, end('retracts', 'answers')]);
    await log.append([{ ...end('retracts'), id: 'withdrawn', concept: 'grant@1' }]);
    expect((await log.scan({})).length).toBe(3);
  });

  it('shows the keeper of an encrypted remote nothing it could read or match', async () => {
    const inner = memoryRemote();
    const log = new Log({ engine: memoryEngine(), door });
    await log.append([{ ...recordOf(0), body: 'a private line' }]);
    await log.push(encrypted(inner, key));
    const [name] = await inner.list();
    const [part] = await log.parts();
    const bytes = (await inner.get(name as string)) as Uint8Array;
    expect(name).not.toBe(part?.tile.id);
    expect(Buffer.from(bytes).includes('private')).toBe(false);
    const other = new Log({ engine: memoryEngine(), door });
    const wrong = await other.pull(encrypted(inner, new Uint8Array(32).fill(6)));
    expect(wrong.refused).toHaveLength(1);
  });
});

/** Enough of each server to check the requests; `npm run live` runs the real ones. */
describe('requests', () => {
  const name = 'ab'.repeat(32);
  const record = (answer: (url: string, init?: RequestInit) => Response) => {
    const seen: string[] = [];
    const fetch: Fetch = async (url, init) => {
      seen.push(`${init?.method ?? 'GET'} ${url}`);
      return answer(url, init);
    };
    return { seen, fetch };
  };

  it('CouchDB: one document with one attachment, and a conflict means it is kept', async () => {
    const { seen, fetch } = record((url, init) =>
      init?.method === 'PUT'
        ? new Response('{}', { status: 409 })
        : url.endsWith('_all_docs')
          ? Response.json({ rows: [{ id: name }, { id: '_design/x' }] })
          : new Response(Uint8Array.of(1, 2)),
    );
    const remote = couchRemote({ fetch, url: 'http://couch.test/db/' });
    await remote.put(name, Uint8Array.of(1, 2));
    expect(await remote.list()).toEqual([name]);
    expect(await remote.get(name)).toEqual(Uint8Array.of(1, 2));
    expect(seen).toEqual([
      `PUT http://couch.test/db/${name}`,
      'GET http://couch.test/db/_all_docs',
      `GET http://couch.test/db/${name}/tile`,
    ]);
  });

  it('CouchDB: names what came after a point, and all of it when the point is not known', async () => {
    const changes = (results: unknown[]) => Response.json({ results, last_seq: '9-x' });
    const { seen, fetch } = record((url) =>
      url.endsWith('since=lost')
        ? new Response('{}', { status: 400 })
        : changes([{ id: name }, { id: 'cd'.repeat(32), deleted: true }, { id: '_design/x' }]),
    );
    const { since } = couchRemote({ fetch, url: 'http://couch.test/db' });
    expect(await since?.('8-y')).toEqual({ names: [name], upTo: '9-x', whole: false });
    expect(await since?.(null)).toEqual({ names: [name], upTo: '9-x', whole: true });
    expect(await since?.('lost')).toEqual({ names: [name], upTo: '9-x', whole: true });
    expect(seen.slice(0, 2)).toEqual([
      'GET http://couch.test/db/_changes?since=8-y',
      'GET http://couch.test/db/_changes?since=0',
    ]);
  });

  it('S3: follows a list across pages, and says what failed', async () => {
    const { fetch } = record((url) =>
      url.includes('continuation-token=a%26b')
        ? new Response(`<Key>tiles/${name}</Key>`)
        : url.includes('list-type')
          ? new Response(
              '<Key>tiles/other</Key><NextContinuationToken>a&amp;b</NextContinuationToken>',
            )
          : new Response('<Code>AccessDenied</Code>', { status: 403 }),
    );
    const remote = s3Remote({ fetch, url: 'http://s3.test/bucket' });
    expect(await remote.list()).toEqual([name]);
    await expect(remote.get(name)).rejects.toThrow('S3 get: 403 <Code>AccessDenied</Code>');
  });
});
