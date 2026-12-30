/**
 * A concept read as a table: named columns, each a path into the record. Tiles never change, so the
 * rows taken out of one are kept beside it.
 *
 * @module
 */
import { type HeldCut } from '@cosys/prismql';
import { type Lost, type Part } from '../kernel/log.js';
export interface Column {
    /**
     * A path into the body, with `.` between keys; or the record's own `@id`, `@author`, `@stamp` or
     * `@entity`; or `@ref.<role>`, the target it points at in that role when there is exactly one.
     */
    readonly path: string;
    /**
     * A value of another type is null. A `text` column takes any value, written as JSON when it is no
     * text, so a number with a fraction is read with `cast(x as double)`.
     */
    readonly type: 'text' | 'int' | 'bool';
}
export interface Table {
    readonly concept: string;
    readonly columns: Readonly<Record<string, Column>>;
    /**
     * Only the latest version of each entity: one (`head`), or all that stand beside each other (`tips`). A
     * query of such a table is never settled unless it is asked under a close.
     */
    readonly frontier?: 'head' | 'tips';
}
export type Cell = string | number | boolean | null;
/** What a column of this type shows of a value. */
export declare function shown(v: unknown, type: Column['type']): Cell;
export declare function rowsOf({ tile, rows }: Part, columns: readonly Column[]): Cell[][];
/** The part with only the rows that pass. */
export declare function only(part: Part, test: (at: number) => boolean): Part;
/** The part for a reader that asks only which records exist: those it cannot read are among them. */
export declare const existing: (part: Part) => Part;
/** The records whose content was redacted, or moved away from here. */
export declare const lostIn: (parts: readonly Part[]) => Lost;
/** Names the set of records an answer was read from: equal on every device that holds the same ones. */
export declare function cutOf(parts: readonly Part[]): HeldCut;
