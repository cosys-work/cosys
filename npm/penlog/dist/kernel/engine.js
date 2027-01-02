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
const held = (key) => new PenError(`${key} is already written`);
/** The least string above every string that begins with `prefix`. Keys are ASCII, and none holds a DEL. */
const above = (prefix) => prefix === ''
    ? '\x7f'
    : prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** An engine in memory, for tests and for a log that need not outlive the program. */
export function memoryEngine() {
    const map = new Map();
    // The keys in order. Those written since the last range are at the end, and are sorted in by the next one.
    let keys = [];
    /** The place of the first key at or above `from`. */
    const placeOf = (from) => {
        let [low, high] = [0, keys.length];
        while (low < high) {
            const mid = (low + high) >> 1;
            if (keys[mid] < from)
                low = mid + 1;
            else
                high = mid;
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
            const out = [];
            for (let i = placeOf(prefix); keys[i]?.startsWith(prefix); i++)
                out.push([keys[i], map.get(keys[i])]);
            return out;
        },
        write: async (entries) => {
            const taken = entries.find(([k]) => map.has(k));
            if (taken)
                throw held(taken[0]);
            for (const [k, v] of entries)
                map.set(k, v);
        },
    };
}
/**
 * The table, for a hand-written migration. In SQLite the file itself refuses a change, whichever
 * program sends it, and so does Postgres, but for whoever owns the table. DuckDB has no triggers, so
 * there the rule is held by this module alone.
 */
export function engineSql(dialect) {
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
    if (dialect === 'duckdb')
        return [table];
    // Without a row's number the key is there once, and not a second time in an index.
    const refuse = `begin select raise(abort, 'pen is written in pen'); end`;
    return [
        `${table} without rowid`,
        `create trigger if not exists pen_no_update before update on pen ${refuse}`,
        `create trigger if not exists pen_no_delete before delete on pen ${refuse}`,
        // `insert or replace` removes the old row without firing the delete trigger.
        `create trigger if not exists pen_no_replace before insert on pen when exists (select 1 from pen where k = new.k) ${refuse}`,
    ];
}
/** Entries in one statement: two values each, under SQLite's oldest limit of 999. */
const BATCH = 400;
const batches = (xs, size = BATCH) => Array.from({ length: Math.ceil(xs.length / size) }, (_, i) => xs.slice(i * size, (i + 1) * size));
const bytesOf = (v) => v instanceof Uint8Array ? v : new Uint8Array(v);
/** SQLite or DuckDB, over the table of `engineSql`. */
export function sqlEngine(options) {
    const { dialect, run } = options;
    // Reads and writes share one connection, so a read never lands inside another's transaction.
    let last = Promise.resolve();
    const inTurn = (work) => {
        const mine = last.then(work, work);
        last = mine.catch(() => undefined);
        return mine;
    };
    const select = async (keys) => {
        const found = new Map();
        for (const part of batches([...new Set(keys)]))
            for (const r of await run(`select k, v from pen where k in (${part.map(() => '?').join(', ')})`, part))
                found.set(r['k'], bytesOf(r['v']));
        return found;
    };
    return {
        read: (keys) => inTurn(async () => {
            const found = await select(keys);
            return keys.map((k) => found.get(k) ?? null);
        }),
        range: (prefix) => inTurn(async () => (await run('select k, v from pen where k >= ? and k < ? order by k', [
            prefix,
            above(prefix),
        ])).map((r) => [r['k'], bytesOf(r['v'])])),
        write: (entries) => inTurn(async () => {
            if (entries.length === 0)
                return;
            // SQLite takes the write lock at once, so what is read here still holds at the commit.
            await run(dialect === 'sqlite' ? 'begin immediate' : 'begin transaction', []);
            try {
                const [taken] = await select(entries.map(([k]) => k));
                if (taken)
                    throw held(taken[0]);
                for (const part of batches(entries))
                    await run(`insert into pen (k, v) values ${part.map(() => '(?, ?)').join(', ')}`, part.flat());
                await run('commit', []);
            }
            catch (e) {
                await run('rollback', []).catch(() => undefined);
                throw e;
            }
        }),
    };
}
const UNIQUE = '23505';
/**
 * Postgres, over the table of `engineSql`. Every call is one statement, so a write is all or nothing
 * without a transaction around it, and several programs can use one store. The connection must
 * leave `synchronous_commit` on, or a write reported as done can be lost with the power.
 */
export function pgEngine(options) {
    const { run } = options;
    const read = async (keys) => {
        if (keys.length === 0)
            return [];
        const rows = await run('select k, v from pen where k = any($1::text[])', [[...new Set(keys)]]);
        const found = new Map(rows.map((r) => [r['k'], bytesOf(r['v'])]));
        return keys.map((k) => found.get(k) ?? null);
    };
    return {
        read,
        range: async (prefix) => (await run('select k, v from pen where k >= $1 and k < $2 order by k', [
            prefix,
            above(prefix),
        ])).map((r) => [r['k'], bytesOf(r['v'])]),
        write: async (entries) => {
            if (entries.length === 0)
                return;
            const keys = entries.map(([k]) => k);
            try {
                await run('insert into pen (k, v) select * from unnest($1::text[], $2::bytea[])', [
                    keys,
                    entries.map(([, v]) => v),
                ]);
            }
            catch (e) {
                if (e?.code !== UNIQUE)
                    throw e;
                const at = (await read(keys)).findIndex((v) => v !== null);
                throw held(keys[Math.max(at, 0)]);
            }
        },
    };
}
/** RocksDB, or any other ordered key-value store. */
export function kvEngine(kv) {
    let last = Promise.resolve();
    return {
        read: async (keys) => (await kv.getMany([...keys])).map((v) => (v ? bytesOf(v) : null)),
        range: async (prefix) => {
            const out = [];
            for await (const [k, v] of kv.entries({ gte: prefix, lt: above(prefix) }))
                out.push([k, bytesOf(v)]);
            return out;
        },
        write: (entries) => {
            const mine = last.then(async () => {
                const have = await kv.getMany(entries.map(([k]) => k));
                const at = have.findIndex((v) => v !== undefined && v !== null);
                if (at >= 0)
                    throw held(entries[at][0]);
                await kv.putAll(entries);
            });
            last = mine.catch(() => undefined);
            return mine;
        },
    };
}
