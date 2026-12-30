/**
 * Tiles as Parquet files, for everything that already reads them: DataFusion, DuckDB, pandas, or an
 * Arrow Flight server over the folder. One tile becomes one file, named by the tile and the columns,
 * so writing a folder again adds files and changes none.
 *
 * The writer is small on purpose: one row group, plain values, no compression.
 *
 * @module
 */
import type { Log } from '../kernel/log.js';
import { type Cell, type Table } from './table.js';
declare const TYPES: {
    readonly bool: 0;
    readonly int: 2;
    readonly real: 5;
    readonly text: 6;
};
/** What a file can hold: a table's types, and numbers with a fraction. */
type Kind = keyof typeof TYPES;
/**
 * Rows as the bytes of one Parquet file, not compressed. A cell is taken to be of its column's type and is
 * not checked. `null` is written as a missing value.
 */
export declare function parquetOf(columns: readonly (readonly [name: string, type: Kind])[], rows: readonly (readonly Cell[])[]): Uint8Array;
/** One Parquet file to write. Its name is made of the tile's id and a hash of the columns. */
export interface ParquetFile {
    readonly name: string;
    readonly bytes: Uint8Array;
}
/**
 * A table's tiles as files, those not in `have`. A folder that keeps them all reads a record once
 * for each file it is in, so write a folder that others count from after a cut, into a new folder.
 */
export declare function parquetFiles(log: Log, table: Table, have?: ReadonlySet<string>): Promise<ParquetFile[]>;
export {};
