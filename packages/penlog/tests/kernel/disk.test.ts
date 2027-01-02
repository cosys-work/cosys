import { readFileSync } from 'node:fs';

import { bytesToHex, generateSigningKey, hexToBytes } from '@cosys/crypto';
import { PenError } from '@cosys/meta';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { engineLaws, anything } from '../../src/testing.ts';
import { encryptedEngine } from '../../src/kernel/disk.ts';
import { engineSql, memoryEngine, sqlEngine, type Engine, type Entry } from '../../src/kernel/engine.ts';
import { copyStore, Log } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';

interface Vectors {
  readonly storeKey: string;
  readonly proof: string;
  readonly entries: readonly Readonly<Record<'key' | 'value' | 'name' | 'sealed', string>>[];
}
const VECTORS = JSON.parse(
  readFileSync(new URL('../../vectors/disk.json', import.meta.url), 'utf8'),
) as Vectors;

const KEY = new Uint8Array(32).fill(9);
const open = (under: Engine, key = KEY): Promise<Engine> => encryptedEngine({ under, key });

function sqlite(): Engine {
  const db = new Database(':memory:');
  for (const s of engineSql('sqlite')) db.exec(s);
  return sqlEngine({
    dialect: 'sqlite',
    run: async (text, params) => {
      const s = db.prepare(text);
      if (s.reader) return s.all(...params) as Record<string, unknown>[];
      s.run(...params);
      return [];
    },
  });
}

describe('a log of 1.4.0 in SQLite', () => {
  const opened = (db: Database.Database, refuses = ''): Engine =>
    sqlEngine({
      dialect: 'sqlite',
      run: async (text, params) => {
        if (refuses && text.startsWith(refuses)) throw new Error('disk full');
        const s = db.prepare(text);
        if (s.reader) return s.all(...params) as Record<string, unknown>[];
        s.run(...params);
        return [];
      },
    });
  const old = (): Database.Database => {
    const db = new Database(':memory:');
    const [table, ...triggers] = engineSql('sqlite') as [string, ...string[]];
    for (const s of [`${table} without rowid`, ...triggers]) db.exec(s);
    for (const k of ['t/b', 'r/a', 't/a']) db.prepare('insert into pen values (?, ?)').run(k, Buffer.from(k));
    return db;
  };
  const made = (db: Database.Database): string =>
    (db.prepare(`select sql from sqlite_master where name = 'pen'`).get() as { sql: string }).sql;
  const entry = (k: string): Entry => [k, new Uint8Array(Buffer.from(k))];

  it('gets the table of today when it is opened, with every entry and the same refusals', async () => {
    const db = old();
    const engine = opened(db);
    const [a, b] = await Promise.all([engine.range('t/'), engine.read(['r/a', 'r/b'])]);
    expect(a.map(([k, v]) => [k, Buffer.from(v).toString()])).toEqual([['t/a', 't/a'], ['t/b', 't/b']]);
    expect(b.map((v) => v && Buffer.from(v).toString())).toEqual(['r/a', null]);
    expect(made(db)).not.toMatch(/without rowid/);
    await engine.write([entry('t/c')]);
    await expect(engine.write([entry('t/a')])).rejects.toThrow(PenError);
    for (const change of [`update pen set v = x'00'`, 'delete from pen', `insert or replace into pen values ('t/a', x'00')`])
      expect(() => db.exec(change)).toThrow('pen is written in pen');
    expect(await opened(db).range('')).toHaveLength(4);
  });

  it.each(['create table pen_moved', 'insert into pen_moved', 'drop table', 'alter table', 'create trigger', 'commit'])(
    'keeps its table and its entries where the move fails at: %s',
    async (at) => {
      const db = old();
      const before = made(db);
      expect(await opened(db, at).range('')).toHaveLength(3);
      expect(made(db)).toBe(before);
      expect(db.prepare(`select count(*) as n from sqlite_master where name like 'pen%'`).get()).toEqual({ n: 4 });
      expect(await opened(db).range('')).toHaveLength(3);
      expect(made(db)).not.toMatch(/without rowid/);
    },
  );
});

describe('an encrypted engine', () => {
  it('keeps the laws of an engine, over memory and over SQLite', async () => {
    await engineLaws(() => open(memoryEngine()), { runs: 10 });
    await engineLaws(() => open(sqlite()), { runs: 5 });
  }, 60_000);

  it('is copied without reading an entry more than a few times', async () => {
    const under = memoryEngine();
    let read = 0;
    const counting: Engine = {
      ...under,
      range: async (prefix) => {
        const found = await under.range(prefix);
        read += found.length;
        return found;
      },
    };
    const from = await open(counting);
    const log = new Log({ engine: from, door: () => null });
    for (let i = 0; i < 40; i++)
      await log.append([
        { id: `r${i}`, concept: 'a@1', entity: 'e', author: 'me', stamp: i, refs: [], body: {} },
      ]);
    read = 0;
    const to = memoryEngine();
    await copyStore(from, to);
    expect(read).toBe((await under.range('')).length - 1);
    expect(await to.range('')).toEqual(await from.range(''));
  });

  it('reads what the crate wrote, and gives its names', async () => {
    const under = memoryEngine();
    await under.write([
      ['proof', hexToBytes(VECTORS.proof)],
      ...VECTORS.entries.map((e): Entry => [e.name, hexToBytes(e.sealed)]),
    ]);
    const store = await open(under, hexToBytes(VECTORS.storeKey));
    const read = await store.read(VECTORS.entries.map((e) => e.key));
    expect(read.map((v) => v && bytesToHex(v))).toEqual(VECTORS.entries.map((e) => e.value));
    expect((await store.range('')).map(([k]) => k)).toEqual(
      VECTORS.entries.map((e) => e.key).sort(),
    );

    // Written here, an entry stands under the same name and has the same size.
    const again = memoryEngine();
    await (
      await open(again, hexToBytes(VECTORS.storeKey))
    ).write(VECTORS.entries.map((e) => [e.key, hexToBytes(e.value)]));
    const sizes = (await again.read(VECTORS.entries.map((e) => e.name))).map((v) => v?.length);
    expect(sizes).toEqual(VECTORS.entries.map((e) => e.sealed.length / 2));
  });

  it('refuses a key that is not its own, and one of another length', async () => {
    const under = memoryEngine();
    await (await open(under)).write([['t/a', Uint8Array.of(1)]]);
    await expect(open(under, new Uint8Array(32))).rejects.toThrow(/does not open with this key/);
    await expect(open(under, new Uint8Array(16))).rejects.toThrow(/32 bytes/);
    expect(await (await open(under)).read(['t/a'])).toEqual([Uint8Array.of(1)]);
  });

  it('settles on one key when two programs open a new store at once', async () => {
    const under = memoryEngine();
    const other = new Uint8Array(32).fill(3);
    const same = await Promise.allSettled([open(under), open(under)]);
    expect(same.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    const fresh = memoryEngine();
    const apart = await Promise.allSettled([open(fresh), open(fresh, other)]);
    expect(apart.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('finds out an entry that was changed or moved', async () => {
    const under = memoryEngine();
    await (
      await open(under)
    ).write([
      ['t/a', Uint8Array.of(1)],
      ['t/b', Uint8Array.of(2)],
    ]);
    const all = await under.range('');
    const [proof, a, b] = [...all]
      .sort(([x], [y]) => y.length - x.length || (x < y ? -1 : 1))
      .reverse();
    const holding = async (entries: Entry[]): Promise<Engine> => {
      const e = memoryEngine();
      await e.write(entries);
      return open(e);
    };
    const [[pn, pv], [an, av], [bn, bv]] = [proof, a, b] as [Entry, Entry, Entry];
    const moved = await holding([
      [pn, pv],
      [an, bv],
      [bn, av],
    ]);
    await expect(moved.read(['t/a'])).rejects.toThrow(PenError);
    const flipped = av.slice();
    flipped[30] = (flipped[30] as number) ^ 1;
    const changed = await holding([
      [pn, pv],
      [an, flipped],
      [bn, bv],
    ]);
    await expect(changed.range('t/')).rejects.toThrow(PenError);
  });

  it('names the key that is taken, and not its hash', async () => {
    const store = await open(memoryEngine());
    await store.write([['t/a', Uint8Array.of(1)]]);
    const twice = store.write([
      ['t/b', Uint8Array.of(2)],
      ['t/a', Uint8Array.of(2)],
    ]);
    await expect(twice).rejects.toThrow('t/a is already written');
  });

  it('leaves nothing of a log on the disk to read, not even what a stranger may see', async () => {
    const under = memoryEngine();
    const signer = signerOf(generateSigningKey());
    const engine = await open(under);
    const log = await SealedLog.open({
      content: anything,
      engine,
      vault: memoryVault(),
      signer,
      door: () => null,
    });
    const [id = ''] = await log.append([
      {
        concept: 'reading@1',
        stamp: 1_700_000_000_000,
        entity: 'sita',
        refs: [],
        body: { n: 112 },
      },
    ]);
    await log.snapshot('before the import');
    const disk = (await under.range(''))
      .map(([k, v]) => k + Buffer.from(v).toString('latin1'))
      .join('\n');
    for (const secret of ['reading', 'sita', id, signer.author, 'before', '1700000000000'])
      expect(disk).not.toContain(secret);
    const back = await SealedLog.open({
      content: anything,
      engine: await open(under),
      vault: memoryVault(),
      door: () => null,
    });
    expect((await back.scan({ concepts: ['reading@1'] })).map((r) => r.id)).toEqual([id]);
  });
});
