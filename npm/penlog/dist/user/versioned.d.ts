/**
 * A table of versions for each concept, in SQLite: for questions that go by what is in the records, asked in SQL, or by
 * a library that writes it. The crate makes the same tables.
 *
 * Each record is a row with typed columns, so an update adds a row and a value of the past stays where it was. `<name>` gives
 * the versions in force, and `<name>_versions` all of them, with
 *
 * | column | what it says |
 * | --- | --- |
 * | `id`, `entity`, `author`, `stamp` | the record's own |
 * | `replaced_at` | the least stamp of the records held that replace or end it, or null while it is in force |
 * | `doubted` | 1 when a record that cannot be read here says it replaces or ends it |
 *
 * So `stamp <= ? and (replaced_at is null or replaced_at > ?)` gives what was in force at a time, as far as it is known now.
 *
 * @module
 */
import type { SqlValue } from '../kernel/engine.js';
import { type Log } from '../kernel/log.js';
import { type SealedLog } from '../kernel/sealed.js';
import type { Table } from './table.js';
/** A concept as a table of versions. */
export interface VersionedTable extends Pick<Table, 'concept' | 'columns'> {
    /** Columns that versions are found by without looking at the others, in this order. */
    readonly foundBy?: readonly (readonly string[])[];
    /**
     * The concept of the requests by which its records are ended, such as `deletion-request@1`: what `delete` of a PrismQL schema names.
     * A record then stays until the request for it is held too. Without one, the record that ends it is enough.
     */
    readonly endedBy?: string;
}
type Value = SqlValue | number | null;
/** Runs one statement on a connection that the tables have to themselves. Each `?` takes one of `params`. Rows are objects. */
export type RowRunner = (text: string, params: readonly Value[]) => Promise<readonly Readonly<Record<string, unknown>>[]>;
/**
 * The tables of versions of one log. They are made from the log and can be thrown away. They hold content in the open, so give them a
 * file of their own that is encrypted, and a connection that nothing else writes through.
 */
export declare class VersionedTables {
    private readonly o;
    private readonly tables;
    private last;
    private made;
    constructor(o: {
        readonly log: Log | SealedLog;
        readonly run: RowRunner;
        readonly tables: Readonly<Record<string, VersionedTable>>;
    });
    /**
     * Takes in what the log was brought since the last time, all in one step. Call it at the start and after every write, such as from
     * `onChange`. What was redacted is gone from the file once this ends. When it throws, the next call does the same again.
     */
    follow(): Promise<void>;
    private all;
    /** All or nothing. */
    private whole;
    private make;
    private step;
    /** Notes what the requests among these ask for, and gives their ids. */
    private takeAsks;
    private insert;
    /** What these parts say that the table does not have yet. */
    private newsOf;
    /** Gives whether something was forgotten. */
    private take;
}
export {};
