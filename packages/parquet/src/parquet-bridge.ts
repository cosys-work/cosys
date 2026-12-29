/**
 * What a reader of Parquet files offers: a file's columns and row count, and its rows under a
 * choice of columns and filters. `AddonParquetBridge` reads local files; another source can
 * implement the same interface.
 *
 * @module
 */

/** A cell as it reaches TypeScript. */
export type ParquetValue = string | number | boolean | Uint8Array | null;

/** One comparison a row must pass, applied while the file is read. `values` holds one value. */
export interface ParquetFilter {
  readonly column: string;
  readonly op: '=' | '>' | '>=' | '<' | '<=';
  readonly values: readonly ParquetValue[];
}

/** Reads Parquet files. Each row comes back in the order of `projectedColumns`. */
export interface ParquetBridge {
  /** The file's columns, in its own order, and how many rows it has. */
  getSchema(fileUri: string): Promise<{
    readonly columns: readonly string[];
    readonly rowCount: number;
  }>;
  /** The rows that pass every filter. A filter's column need not be among the projected ones. */
  scan(
    fileUri: string,
    projectedColumns: readonly string[],
    filters: readonly ParquetFilter[],
  ): AsyncIterable<readonly ParquetValue[]>;
}
