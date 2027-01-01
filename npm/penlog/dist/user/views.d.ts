/**
 * How a record becomes rows. Whether a number lies alone in its record or in a stretch of a
 * thousand is PenLog's to choose, so a question names a view and never the stored form. The rows of a view depend on one
 * record alone, so more records give more rows and take none back.
 *
 * | `each` | A row is | Paths it gives besides the record's own |
 * | --- | --- | --- |
 * | none | a record | |
 * | `points` | one number at one time | `@at`, `@value`, `@place` |
 * | `cells` | one cell of an array | `@at.<axis>` for each axis, `@value`, `@place` |
 * | `links` | one ref | `@role`, `@target` |
 *
 * @module
 */
import type { Store } from '@cosys/prismql';
import type { Part, Range, Readable } from '../kernel/log.js';
import type { Tile } from '../kernel/tile.js';
import type { Grid } from './arrays.js';
import type { Pieces } from './files.js';
import { type Points } from './series.js';
import { type Cell, type Column, type Table } from './table.js';
export type Each = ({
    readonly kind: 'points';
} & Pick<Points, 'path' | 'step'>) | ({
    readonly kind: 'cells';
} & Pick<Grid, 'axes' | 'cells'>) | {
    readonly kind: 'links';
};
/** The rows that a tile gives. */
export interface Rows {
    readonly count: number;
    /** Where the rows of each record end. */
    readonly ends: Uint32Array;
    /** What a column shows in one of the rows. */
    readonly cell: (column: Column) => (row: number) => Cell;
}
/** The cells of large blocks, by the place of their record in the tile. */
type Opened = ReadonlyMap<number, Float64Array>;
/**
 * Makes the rows of tiles whose blocks lie in pieces, so that they are at hand after. All of a block is read. It throws when
 * a piece is not here, since a view cannot say which cells it leaves out.
 */
export declare function brought(parts: readonly Pick<Part, 'tile'>[], each: Each | undefined, pieces?: Pieces | readonly Pieces[]): Promise<void>;
export declare function rowsOfEach(tile: Tile, each: Each | undefined, opened?: Opened): Rows;
/** The rows these records give, in the columns asked for. */
export declare function rowsOf(part: Pick<Part, 'tile' | 'rows'>, columns: readonly Column[], each?: Each): Cell[][];
/** Whether a redaction leaves what this path shows: the record's own fields, but for its entity. */
export declare const isKept: (path: string, each: Each | undefined) => boolean;
/** The bounds on a path of the record that follow from bounds on a column, or `null` when none do. */
export declare function boundsOn(path: string, each: Each | undefined, range: Range): [string, Range] | null;
/** The rows of these records, by their place among all rows of the tile. */
export declare function placesIn({ ends }: Rows, records: readonly number[]): number[];
/**
 * A log with views as concepts of their own, for PrismQL and all it is asked in, such as Prisma's and Drizzle's JSON. Each
 * row is a record that can only be read: `level-point@1` in a schema has the columns of the view of that name as its fields.
 * It has the author, stamp and entity of the record it comes from, which its `made-from` ref names, and that record's id with the
 * view's name and the row's place after it. The rest is the log's own.
 */
export declare function withViews(log: {
    readonly store: Store;
} & Pick<Readable, 'parts' | 'partsAbout' | 'partsOf'>, views: Readonly<Record<string, Table>>, 
/** Where the pieces of large blocks are looked for. */
pieces?: Pieces | readonly Pieces[]): Store;
export {};
