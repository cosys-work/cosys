/**
 * **As of: the rewrite both data layers read through** (ADR-37 §14; PLAN M56-15, M56-16).
 *
 * A row log is a table of signed rows (TApp's and Care's `entries`, the desk's `patient_entries`)
 * and the views over it. To read it as of a time, a query is put behind common table expressions
 * that SQLite reads before the schema's own objects: the table as its **cut** (the rows whose stamp,
 * the time in their ULID, ADR-35 §2, is at or before `asOf`), and each view over the table that the
 * query names as its own text over the cut, then only the rows whose `occurred_at` answers
 * `validAt`. Later table expressions read earlier ones, so a view's `FROM entries` reads the cut.
 * The views are read from `sqlite_master` by the handle that uses this (`viewsOver`), so a view
 * added later cannot read now by being left out.
 *
 * Pure: the handles (`@tapp/data/db/as-of`, the desk's `src/data/db/as-of.ts`) own the connection.
 *
 * @module
 */
/** When the content was true: an instant, or the interval `[from, to)`, as ISO 8601 with an offset. */
export type ValidAt = {
    readonly at: string;
} | {
    readonly from: string;
    readonly to: string;
};
/** What an as-of read asks: the record time (ISO 8601, or epoch milliseconds) and the valid time. */
export interface AsOf {
    /** Record time: the cut. Absent is everything held, a row stamped ahead of the clock included. */
    readonly asOf?: string | number;
    /** Valid time: which rows of the read are shown. Absent is all of them. */
    readonly validAt?: ValidAt;
    /**
     * A seal, as asked (`--as-of seal:<id>`; ADR-27 §10.4 as decided 2026-11-28, PLAN M64-17): the row
     * whose names the read is cut to. The handle that reads the log resolves it into `rows`.
     */
    readonly seal?: string;
    /** The cut as a set: exactly these rows of the log, as a seal names them. With `asOf`, both hold. */
    readonly rows?: readonly string[];
}
/** The first ten characters of a ULID stamped at `ms`: a cut's bound. */
export declare function ulidTimePrefix(ms: number): string;
/** A record time as epoch milliseconds. */
export declare function recordTime(asOf: string | number): number;
/** A view over a row log: its name and the select its `CREATE VIEW` holds. */
export interface LogView {
    readonly name: string;
    readonly body: string;
}
/** The views over `table` among `sqlite_master`'s rows (`name`, `sql`), with the select each wraps. */
export declare function viewsOver(rows: readonly (readonly unknown[])[], table: string): LogView[];
/**
 * `query` read as of `asOf` over the log `table`, its `views`, and its `indexes`: tables keyed by a
 * row of the log in their `entry_id` (ADR-23 §3's `entry_refs`), cut by that row's stamp so a link
 * from after the cut is not read either. Its parameters come first.
 */
export declare function withAsOf(query: string, asOf: AsOf, views: readonly LogView[], table: string, indexes?: readonly string[]): {
    sql: string;
    params: unknown[];
};
/** Thrown for a write through an as-of handle: the record as it stood is not a place to write. */
export declare class AsOfWriteError extends Error {
    name: string;
    constructor();
}
/** A write an as-of handle lets through: an insert into one named table, and why. */
export interface AllowedWrite {
    readonly table: string;
    readonly why: string;
}
/**
 * Whether a statement may go through an as-of handle. A read may; so may transaction control; and
 * so may an insert into a table `allowed` names, which is the whole list of what a read writes
 * (a key made on first use, a read's audit line, C4). Every other write is refused, the log and
 * its index above all: the record as it stood is not a place to write.
 */
export declare function mayRunAsOf(query: string, allowed: readonly AllowedWrite[]): boolean;
/** Whether a statement is a read, which the rewrite applies to. */
export declare const isRead: (query: string) => boolean;
/** The query that lists a database's views. */
export declare const VIEWS_QUERY = "SELECT name, sql FROM sqlite_master WHERE type = 'view'";
/** The usage fragment a read command gains in every command line (PLAN M56-17). */
export declare const AS_OF_USAGE = "[--as-of <ISO|now|seal:<id>>] [--valid-at <ISO|ISO/ISO>]";
/**
 * What `--as-of` and `--valid-at` ask, as typed: `--as-of` an instant or `now` (everything held),
 * `--valid-at` an instant or `<from>/<to>`. Throws a `RangeError` naming the flag for anything else.
 */
export declare function parseAsOf(asOf: string | undefined, validAt: string | undefined): AsOf;
/** An as-of read as an audit line's detail, or nothing for a read of everything held (C4). */
export declare function asOfDetail(asOf: AsOf): string | undefined;
/**
 * **What an as-of read by time says it is** (ADR-37 §14 as amended 2026-11-27; PLAN M63-2): a cut
 * by stamps is what this device held then, read by the times its writers claimed, and not what was
 * so for every party, since a writer may backdate (`backdate_changes_outcome`). A read as of a seal
 * rests on rows every party agreed, and a read of everything held is the current read: neither
 * has this line.
 */
export declare function asHeld(asOf: AsOf): string | undefined;
/** The options a read that takes a time cut declares. */
export declare const TIME_CUT_OPTIONS: readonly string[];
/**
 * The refusal of `--as-of` or `--valid-at` by a command that cannot honour them: never answered as
 * of now in their place (PLAN M56-17). A read that keeps no record time says why in `reason`; any
 * other command is not a read of the record.
 */
export declare function noTimeCut(reason: string | undefined): string;
