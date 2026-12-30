/**
 * What PenLog asks of the program that keeps its bytes: an ordered map that is only ever added to.
 * Postgres, SQLite, DuckDB and RocksDB each give one, and `engineLaws` in `@cosys/penlog/testing` states what
 * each owes. Everything above this file is the same code whichever engine is underneath.
 *
 * Keys are ASCII, so every engine sorts them alike.
 *
 * @module
 */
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
/** An engine in memory, for tests and for a log that need not outlive the program. */
export declare function memoryEngine(): Engine;
/** What PenLog gives a statement as a parameter: a key as text, or bytes. */
export type SqlValue = string | Uint8Array;
/**
 * Runs one statement on a connection that PenLog has to itself, since it opens transactions on it.
 * Each `?` takes one of `params`. A `select` gives its rows as objects with `k` and `v`.
 */
export type SqlRunner = (text: string, params: readonly SqlValue[]) => Promise<readonly Readonly<Record<string, unknown>>[]>;
/**
 * The table, for a hand-written migration. In SQLite the file itself refuses a change, whichever
 * program sends it, and so does Postgres, but for whoever owns the table. DuckDB has no triggers, so
 * there the rule is held by this module alone.
 */
export declare function engineSql(dialect: 'postgres' | 'sqlite' | 'duckdb'): string[];
/** SQLite or DuckDB, over the table of `engineSql`. */
export declare function sqlEngine(options: {
    readonly dialect: 'sqlite' | 'duckdb';
    readonly run: SqlRunner;
}): Engine;
/**
 * Runs one statement on Postgres, on any connection of a pool. `$1` and `$2` take a text, a list of
 * texts or a list of bytes. A failure carries Postgres's own `code`, as every driver gives it.
 */
export type PgRunner = (text: string, params: readonly (string | readonly string[] | readonly Uint8Array[])[]) => Promise<readonly Readonly<Record<string, unknown>>[]>;
/**
 * Postgres, over the table of `engineSql`. Every call is one statement, so a write is all or nothing
 * without a transaction around it, and several programs can use one store. The connection must
 * leave `synchronous_commit` on, or a write reported as done can be lost with the power.
 */
export declare function pgEngine(options: {
    readonly run: PgRunner;
}): Engine;
/** The part of a RocksDB binding PenLog uses. RocksDB lets one process open a store at a time. */
export interface OrderedKv {
    getMany(keys: string[]): Promise<(Uint8Array | null | undefined)[]>;
    /** The entries from `gte` up to but not including `lt`, in order. */
    entries(range: {
        gte: string;
        lt: string;
    }): AsyncIterable<readonly [string, Uint8Array]>;
    /** Puts every entry in one synced batch. */
    putAll(entries: readonly Entry[]): Promise<void>;
}
/** RocksDB, or any other ordered key-value store. */
export declare function kvEngine(kv: OrderedKv): Engine;
