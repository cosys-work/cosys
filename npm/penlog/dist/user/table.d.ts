/**
 * A concept read as a table: named columns, each a path into the record. Tiles never change, so the
 * rows taken out of one are kept beside it.
 *
 * @module
 */
import type { Archetype, ArchetypeName } from '@cosys/meta';
import { type HeldCut } from '@cosys/prismql';
import { type Lost, type Part } from '../kernel/log.js';
import type { Each } from './views.js';
/** One column of a table: where in a record its value is, and what type it shows. */
export interface Column {
    /**
     * A path into the body, with `.` between keys; or the record's own `@id`, `@author`, `@stamp` or
     * `@entity`; or `@ref.<role>`, the target it points at in that role when there is exactly one. A table with
     * `each` has more, which `Each` lists.
     */
    readonly path: string;
    /**
     * A value of another type is null. `real` is any number, and `int` a whole one. A `text` column takes
     * any value, written as JSON when it is no text.
     */
    readonly type: 'text' | 'int' | 'real' | 'bool';
}
/**
 * A concept read as a table, with a row for each record, or only for the latest versions when `frontier` is
 * given.
 */
export interface Table {
    readonly concept: string;
    readonly columns: Readonly<Record<string, Column>>;
    /** What a row is, where it is not a whole record: a number of a series, a cell of an array, or a link. */
    readonly each?: Each;
    /**
     * Only the latest version of each entity: one (`head`), or all that stand beside each other (`tips`). A
     * query of such a table is never settled unless it is asked under a close.
     */
    readonly frontier?: 'head' | 'tips';
    /**
     * A row for each entity, with what its records come to by this archetype, as `value` of `records` gives it. A column's path goes into that, or is
     * `@entity`. As with `frontier`, a query of it is never settled unless it is asked under a close.
     */
    readonly merged?: Archetype | ArchetypeName;
}
/** What one place in a table holds. `null` stands for a value that is missing or of another type. */
export type Cell = string | number | boolean | null;
/** What a column of this type shows of a value. */
export declare function shown(v: unknown, type: Column['type']): Cell;
/** The part with only the rows that pass. */
export declare function only(part: Part, test: (at: number) => boolean): Part;
/** The part for a reader that asks only which records exist: those it cannot read are among them. */
export declare const existing: (part: Part) => Part;
/** Which records a part has, for whoever says what an answer was read from. */
export type RowsOf = Pick<Part, 'rows' | 'closed'> & {
    readonly tile: Pick<Part['tile'], 'id' | 'count' | 'ids'>;
};
/** The records whose content was redacted, or moved away from here. */
export declare const lostIn: (parts: readonly RowsOf[]) => Lost;
/** Names the set of records an answer was read from: equal on every device that holds the same ones. */
export declare function cutOf(parts: readonly RowsOf[]): HeldCut;
