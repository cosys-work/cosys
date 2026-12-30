/**
 * Writing through a table. A row shows some of a record, and a change to the row is a new version of the
 * record: what the table shows as the reader set it, and all it does not show as it was. That is a lens, with
 * its laws: a row reads back as it was set, a row set to what it shows writes nothing, and of two changes the
 * last one stands. Here the change is a record that `supersedes` the old one, and the old one stays.
 *
 * @module
 */
import type { Readable } from '../kernel/log.js';
import type { Draft } from '../kernel/sealed.js';
import { type Cell, type Table } from './table.js';
/**
 * A change to one row of a table, for `edited` to make into a record. A column that is not named in `set`
 * keeps its value.
 */
export interface Edit {
    /** The record whose row is changed: what a column of `@id` shows. */
    readonly id: string;
    /** New values, by the names of the table's columns. */
    readonly set: Readonly<Record<string, Cell>>;
    readonly stamp: number;
    /** Other versions of the same entity that this one takes the place of, once somebody has chosen between them. */
    readonly also?: readonly string[];
}
/**
 * The record to append for a change to a row, or `null` when it changes nothing. A `SealedLog` takes it as it
 * is, and a `Log` once it has an id and an author. The door judges it like any other.
 *
 * It is a `PenError` when a later version of the row is held, when the row's content cannot be read, and when
 * the table cannot show what was set or hides something that would be lost.
 */
export declare function edited(log: Readable, table: Table, edit: Edit): Promise<Draft | null>;
