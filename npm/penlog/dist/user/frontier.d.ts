/**
 * The latest version of each entity, and a flat file of them for a report.
 *
 * A record is out of date once another that is held says it `supersedes` it. What has come and what has
 * been superseded or ended both only grow, so the frontier, which is one less the other, comes out the same in
 * whatever order records arrive. It is not settled itself: a record that comes later may
 * supersede one in it. Ask a snapshot of the log, or in SQL under a close, for one that stays as it is.
 *
 * @module
 */
import type { Part, Readable } from '../kernel/log.js';
import { type AsHeld } from './answer.js';
import { type Cell, type Column } from './table.js';
/**
 * `tips` is every version that nothing supersedes or ends. An entity has more than one when two people changed it
 * apart. `head` is one of them, the same on every device that holds the same records: the one with the
 * longest line of versions behind it, then the latest stamp, then the greatest id.
 */
export type Frontier = 'head' | 'tips';
/** Of `parts`, the rows in the frontier. `all` is every record that may supersede or end one of them. */
export declare function frontierIn(parts: readonly Part[], all: readonly Part[], which: Frontier): {
    parts: Part[];
    tips: ReadonlyMap<string, number>;
};
/** The records stamped by then, of a concept or of all. */
export declare function byThen(log: Readable, concepts?: readonly string[], asOf?: number): Promise<Part[]>;
/** What a column of a flat table holds. `real` is a number that may have a fraction. */
export type FlatType = Column['type'] | 'real';
/** A flat table: the names and types of its columns, and the cells of each row in that order. */
export interface Flat {
    readonly columns: readonly (readonly [name: string, type: FlatType])[];
    /** One for each version, by entity and then by id. */
    readonly rows: readonly (readonly Cell[])[];
}
/** Which concept to export, as of when, and which versions of each entity. */
export interface ExportQuery {
    readonly concept: string;
    /** Only records stamped at or before this. */
    readonly asOf?: number;
    /** `head` when absent. */
    readonly frontier?: Frontier;
}
/**
 * The latest version of every entity of a concept as one flat table. Each row begins with whose version it is,
 * its id, who wrote it, its stamp as `_updated`, and in `_tips` how many versions stand beside each other for
 * that entity: more than 1 means that somebody has to choose. Then comes a column for each value found in
 * the bodies, such as `address.city`.
 */
export declare function flatFrontier(log: Readable, q: ExportQuery): Promise<AsHeld<Flat>>;
/** What a frontier of these concepts is read from: their records, and those of others that supersede or ask for one to be ended. */
export declare const readFor: (concepts: readonly string[], all: readonly Part[]) => Part[];
/**
 * CSV by RFC 4180, with the names first. A text that a spreadsheet would run as a formula gets a `'` in front,
 * since anyone who can write a record could write one.
 */
export declare function csvOf({ columns, rows }: Flat): string;
/**
 * The same as a file to keep or send. Its name says the concept, the time asked about, and which records it was
 * read from, so one made again from the same records has the same name and the same bytes.
 */
export declare function exported(log: Readable, q: ExportQuery, as: 'csv' | 'parquet'): Promise<AsHeld<{
    readonly name: string;
    readonly bytes: Uint8Array;
}>>;
