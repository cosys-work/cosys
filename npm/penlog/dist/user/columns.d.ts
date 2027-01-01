/**
 * Columns as Arrow lays them out, made from a tile. An engine that takes them reads the bytes where they
 * are, so a question hands it nothing but which rows to read.
 *
 * @module
 */
import type { Cell, Column } from './table.js';
import type { Rows } from './views.js';
/** A column of a batch, as `@cosys/datafusion` takes it. */
export type Laid = {
    readonly name: string;
    /** One bit for each row that has a value, the lowest first. Left out when every row has one. */
    readonly valid?: Uint8Array;
} & ({
    readonly type: 'int';
    readonly data: BigInt64Array;
} | {
    readonly type: 'real';
    readonly data: Float64Array;
}
/** One bit for each row, the lowest first. */
 | {
    readonly type: 'bool';
    readonly data: Uint8Array;
}
/** The UTF-8 of all rows one after another, where each begins, and where the last ends. */
 | {
    readonly type: 'text';
    readonly data: Uint8Array;
    readonly offsets: Int32Array;
});
/** Cells of one type, in Arrow's layout. A text may not be half a character, as no record's is. */
export declare function laid(name: string, type: Column['type'], cells: readonly Cell[]): Laid;
/** Every row that a tile gives, in the columns a table asks for. */
export declare const columnsOf: (rows: Rows, columns: Readonly<Record<string, Column>>) => Laid[];
