/**
 * What PenLog asks of the program that keeps its bytes: an ordered map that is only ever added to.
 * Postgres, SQLite, DuckDB and RocksDB each give one, and `engineLaws` in `@cosys/penlog/testing` states what
 * each owes. Everything above this file is the same code whichever engine is underneath.
 *
 * Keys are ASCII, so every engine sorts them alike.
 *
 * @module
 */

import { PenError } from '@cosys/meta';

/** One thing in an engine's map: an ASCII key and the bytes under it. */
export type Entry = readonly [key: string, value: Uint8Array];

/**
 * An ordered map that is only ever added to: what PenLog keeps a log in. To write one for another database,
 * hold it to `engineLaws` in `@cosys/penlog/testing`.
 */
export interface Engine {
  /** The values held under these keys, in their order; `null` where there is none. */
  read(keys: readonly string[]): Promise<(Uint8Array | null)[]>;
  /** Every entry whose key begins with `prefix`, sorted by key. */
  range(prefix: string): Promise<Entry[]>;
  /**
   * One of the 256 shares of what is under `kind/`, by two hex digits, so that a store is copied without
   * holding all of it in memory. An engine whose keys are hashes has it, since `range` is no such help there.
   */
  share?(kind: string, digits: string): Promise<Entry[]>;
  /**
   * Adds all of the entries or none. When a key is already held it adds none and throws a
   * `PenError`. There is no verb that changes or removes an entry.
   */
  write(entries: readonly Entry[]): Promise<void>;
}

const held = (key: string): PenError => new PenError(`${key} is already written`);

/** The least string above every string that begins with `prefix`. Keys are ASCII, and none holds a DEL. */
const above = (prefix: string): string =>
  prefix === ''
    ? '\x7f'
    : prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** An engine in memory, for tests and for a log that need not outlive the program. */
export function memoryEngine(): Engine {
  const map = new Map<string, Uint8Array>();
  // The keys in order. Those written since the last range are at the end, and are sorted in by the next one.
  let keys: string[] = [];
  /** The place of the first key at or above `from`. */
  const placeOf = (from: string): number => {
    let [low, high] = [0, keys.length];
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((keys[mid] as string) < from) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  return {
    read: async (wanted) => wanted.map((k) => map.get(k) ?? null),
    range: async (prefix) => {
      if (keys.length < map.size) {
        const fresh = [...map.keys()].slice(keys.length);
        keys = [...keys, ...fresh].sort(byText);
      }
      const out: Entry[] = [];
      for (let i = placeOf(prefix); keys[i]?.startsWith(prefix); i++)
        out.push([keys[i] as string, map.get(keys[i] as string) as Uint8Array]);
      return out;
    },
    write: async (entries) => {
      const taken = entries.find(([k]) => map.has(k));
      if (taken) throw held(taken[0]);
      for (const [k, v] of entries) map.set(k, v);
    },
  };
}

/** What PenLog gives a statement as a parameter: a key as text, or bytes. */
export type SqlValue = string | Uint8Array;

/**
 * Runs one statement on a connection that PenLog has to itself, since it opens transactions on it.
 * Each `?` takes one of `params`. A `select` gives its rows as objects with `k` and `v`.
 */
export type SqlRunner = (
  text: string,
  params: readonly SqlValue[],
) => Promise<readonly Readonly<Record<string, unknown>>[]>;

/**
 * The table, for a hand-written migration. In SQLite the file itself refuses a change, whichever
 * program sends it, and so does Postgres, but for whoever owns the table. DuckDB has no triggers, so
 * there the rule is held by this module alone.
 */
export function engineSql(dialect: 'postgres' | 'sqlite' | 'duckdb'): string[] {
  if (dialect === 'postgres')
    return [
      // Sorted by its bytes, as every engine sorts, and not by the rules of a language.
      'create table if not exists pen (k text collate "C" primary key, v bytea not null)',
      `create or replace function pen_refuse() returns trigger language plpgsql as $$
begin raise exception 'pen is written in pen'; end $$`,
      `create or replace trigger pen_no_change before update or delete or truncate on pen
for each statement execute function pen_refuse()`,
    ];
  const table = `create table if not exists pen (k ${dialect === 'sqlite' ? 'text' : 'varchar'} primary key not null, v blob not null)`;
  if (dialect === 'duckdb') return [table];
  // Not `without rowid`, though the key would then be there once: SQLite keeps such rows in the tree that it searches, and reads
  // whole tiles on its way to a key. With 100,000 records a save took 3 to 5 times as long.
  const refuse = `begin select raise(abort, 'pen is written in pen'); end`;
  return [
    table,
    `create trigger if not exists pen_no_update before update on pen ${refuse}`,
    `create trigger if not exists pen_no_delete before delete on pen ${refuse}`,
    // `insert or replace` removes the old row without firing the delete trigger.
    `create trigger if not exists pen_no_replace before insert on pen when exists (select 1 from pen where k = new.k) ${refuse}`,
  ];
}

/** Entries in one statement: two values each, under SQLite's oldest limit of 999. */
const BATCH = 400;

const batches = <T>(xs: readonly T[], size = BATCH): T[][] =>
  Array.from({ length: Math.ceil(xs.length / size) }, (_, i) => xs.slice(i * size, (i + 1) * size));

const bytesOf = (v: unknown): Uint8Array =>
  v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer);

/**
 * PenLog 1.4.0 made the table `without rowid`, which is slow once a log has large tiles. This gives it the table of `engineSql`, all
 * in one transaction. Where that fails, as in a file that is only read, the log goes on with the table it has.
 */
async function moveRows(run: SqlRunner): Promise<void> {
  const slow = async (): Promise<boolean> => {
    const [made] = await run(`select sql as k from sqlite_master where type = 'table' and name = 'pen'`, []);
    return /without\s+rowid\s*$/i.test(String(made?.['k'] ?? ''));
  };
  try {
    if (!(await slow())) return;
    await run('begin immediate', []);
  } catch {
    return;
  }
  try {
    // Another program may have moved them since.
    if (await slow()) {
      const [table, ...triggers] = engineSql('sqlite') as [string, ...string[]];
      await run(table.replace('if not exists pen ', 'pen_moved '), []);
      await run('insert into pen_moved (k, v) select k, v from pen order by k', []);
      await run('drop table pen', []);
      await run('alter table pen_moved rename to pen', []);
      for (const trigger of triggers) await run(trigger, []);
    }
    await run('commit', []);
  } catch {
    await run('rollback', []).catch(() => undefined);
  }
}

/** SQLite or DuckDB, over the table of `engineSql`. */
export function sqlEngine(options: {
  readonly dialect: 'sqlite' | 'duckdb';
  readonly run: SqlRunner;
}): Engine {
  const { dialect, run } = options;
  // Reads and writes share one connection, so a read never lands inside another's transaction.
  let last: Promise<unknown> | undefined;
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    last ??= dialect === 'sqlite' ? moveRows(run) : Promise.resolve();
    const mine = last.then(work, work);
    last = mine.catch(() => undefined);
    return mine;
  };
  const select = async (keys: readonly string[]): Promise<Map<string, Uint8Array>> => {
    const found = new Map<string, Uint8Array>();
    for (const part of batches([...new Set(keys)]))
      for (const r of await run(
        `select k, v from pen where k in (${part.map(() => '?').join(', ')})`,
        part,
      ))
        found.set(r['k'] as string, bytesOf(r['v']));
    return found;
  };
  return {
    read: (keys) =>
      inTurn(async () => {
        const found = await select(keys);
        return keys.map((k) => found.get(k) ?? null);
      }),
    range: (prefix) =>
      inTurn(async () =>
        (
          await run('select k, v from pen where k >= ? and k < ? order by k', [
            prefix,
            above(prefix),
          ])
        ).map((r) => [r['k'] as string, bytesOf(r['v'])] as const),
      ),
    write: (entries) =>
      inTurn(async () => {
        if (entries.length === 0) return;
        // SQLite takes the write lock at once, so what is read here still holds at the commit.
        await run(dialect === 'sqlite' ? 'begin immediate' : 'begin transaction', []);
        try {
          const [taken] = await select(entries.map(([k]) => k));
          if (taken) throw held(taken[0]);
          for (const part of batches(entries))
            await run(
              `insert into pen (k, v) values ${part.map(() => '(?, ?)').join(', ')}`,
              part.flat() as SqlValue[],
            );
          await run('commit', []);
        } catch (e) {
          await run('rollback', []).catch(() => undefined);
          throw e;
        }
      }),
  };
}

/**
 * Runs one statement on Postgres, on any connection of a pool. `$1` and `$2` take a text, a list of
 * texts or a list of bytes. A failure carries Postgres's own `code`, as every driver gives it.
 */
export type PgRunner = (
  text: string,
  params: readonly (string | readonly string[] | readonly Uint8Array[])[],
) => Promise<readonly Readonly<Record<string, unknown>>[]>;

const UNIQUE = '23505';

/**
 * Postgres, over the table of `engineSql`. Every call is one statement, so a write is all or nothing
 * without a transaction around it, and several programs can use one store. The connection must
 * leave `synchronous_commit` on, or a write reported as done can be lost with the power.
 */
export function pgEngine(options: { readonly run: PgRunner }): Engine {
  const { run } = options;
  const read = async (keys: readonly string[]): Promise<(Uint8Array | null)[]> => {
    if (keys.length === 0) return [];
    const rows = await run('select k, v from pen where k = any($1::text[])', [[...new Set(keys)]]);
    const found = new Map(rows.map((r) => [r['k'] as string, bytesOf(r['v'])]));
    return keys.map((k) => found.get(k) ?? null);
  };
  return {
    read,
    range: async (prefix) =>
      (
        await run('select k, v from pen where k >= $1 and k < $2 order by k', [
          prefix,
          above(prefix),
        ])
      ).map((r) => [r['k'] as string, bytesOf(r['v'])] as const),
    write: async (entries) => {
      if (entries.length === 0) return;
      const keys = entries.map(([k]) => k);
      try {
        await run('insert into pen (k, v) select * from unnest($1::text[], $2::bytea[])', [
          keys,
          entries.map(([, v]) => v),
        ]);
      } catch (e) {
        if ((e as { code?: unknown } | null)?.code !== UNIQUE) throw e;
        const at = (await read(keys)).findIndex((v) => v !== null);
        throw held(keys[Math.max(at, 0)] as string);
      }
    },
  };
}

/** The part of a RocksDB binding PenLog uses. RocksDB lets one process open a store at a time. */
export interface OrderedKv {
  getMany(keys: string[]): Promise<(Uint8Array | null | undefined)[]>;
  /** The entries from `gte` up to but not including `lt`, in order. */
  entries(range: { gte: string; lt: string }): AsyncIterable<readonly [string, Uint8Array]>;
  /** Puts every entry in one synced batch. */
  putAll(entries: readonly Entry[]): Promise<void>;
}

/** RocksDB, or any other ordered key-value store. */
export function kvEngine(kv: OrderedKv): Engine {
  let last: Promise<unknown> = Promise.resolve();
  return {
    read: async (keys) => (await kv.getMany([...keys])).map((v) => (v ? bytesOf(v) : null)),
    range: async (prefix) => {
      const out: Entry[] = [];
      for await (const [k, v] of kv.entries({ gte: prefix, lt: above(prefix) }))
        out.push([k, bytesOf(v)]);
      return out;
    },
    write: (entries) => {
      const mine = last.then(async () => {
        const have = await kv.getMany(entries.map(([k]) => k));
        const at = have.findIndex((v) => v !== undefined && v !== null);
        if (at >= 0) throw held((entries[at] as Entry)[0]);
        await kv.putAll(entries);
      });
      last = mine.catch(() => undefined);
      return mine;
    },
  };
}
