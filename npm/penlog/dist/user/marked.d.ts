/**
 * A free plan made to say which records each of its rows comes from. Each table read gives one more column, the id of
 * the record, and every operator above passes those columns on. So the new plan is an ordinary one that any engine
 * runs, and each of its rows is one way to derive a row of the answer: the records that were joined to make it. All the
 * ways to one row, added up, are its provenance polynomial (Green, Karvounarakis and Tannen, 2007).
 *
 * It takes what `judge` calls free, but for what a mark cannot be passed through: a condition on a total, or a total of
 * totals. It fails closed: a part that is not listed here is refused.
 *
 * @module
 */
import type { SqlRow } from './sql.js';
/** What a row adds to a total that stands in this column: one for a `count`, if it holds anything, or the value itself. */
export type Total = 'count' | 'max' | 'min';
/** A plan whose rows are the ways to derive each row of the answer. */
export interface Marked {
    readonly plan: Uint8Array;
    /** The columns of the answer, in order. In a column with a `total` stands what this way adds to it. */
    readonly columns: readonly {
        readonly name: string;
        readonly total: Total | null;
    }[];
    /** The columns with the id of a record, one for each time a table is read. Null where the way reads none there. */
    readonly marks: readonly string[];
    /** The columns with what a total was grouped by and the answer leaves out. Rows that differ there are two. */
    readonly groups: readonly string[];
}
/**
 * The plan that gives the ways. `records` says which tables are of records, and each of those must be given to the engine
 * with one more column after its own, named `mark`, that holds the record's id. No more than `most` ways are given. The
 * text says why a plan cannot be marked. `where` gives only the ways to rows that hold these values, in columns that are no total.
 */
export declare function marked(plan: Uint8Array, records: (table: string) => boolean, { mark, most, where, }?: {
    readonly mark?: string;
    readonly most?: number;
    readonly where?: SqlRow;
}): Marked | string;
