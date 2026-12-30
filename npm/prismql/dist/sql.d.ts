/**
 * A store on any SQL database. There is one body of SQL, three statements and a table definition,
 * and a backend is only the function that runs a statement: `drizzleRunner` and `prismaRunner` are
 * two, and any driver's own query call is another. What an ORM adds of its own (an upsert, an
 * update, a cascade) is therefore out of reach, and `storeLaws` holds for every backend or for none.
 *
 * @module
 */
import type { Store } from './store.js';
/** The SQL that a store writes. */
export type Dialect = 'sqlite' | 'postgres';
/**
 * Runs one statement. `text` has a `?` for each of `params` in order (SQLite), or `$1`, `$2`, ...
 * (Postgres). `columns` is given for a `select` and names what each row holds, in order: the rows
 * come back as objects under those names. Without it nothing is read back.
 */
export type SqlRunner = (text: string, params: readonly (string | number)[], columns?: readonly string[]) => Promise<readonly Readonly<Record<string, unknown>>[]>;
/** What a SQL store is given: the dialect, and how to run a statement. */
export interface SqlStoreOptions {
    readonly dialect: Dialect;
    readonly run: SqlRunner;
}
/**
 * The two tables, with the pen rule held by the database itself: an `UPDATE` or a `DELETE` on either
 * fails, whichever program sends it. Statements are separate, for a hand-written migration.
 *
 * `prism_refs` is an index over the refs a record already carries, so it can be dropped
 * and rebuilt.
 */
export declare function ledgerSql(dialect: Dialect): string[];
/** A store over the tables of `ledgerSql`. */
export declare function sqlStore({ dialect, run }: SqlStoreOptions): Store;
