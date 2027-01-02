/**
 * What the records of each entity come to, as the rows of a table for SQL.
 *
 * @module
 */
import type { Part } from '../kernel/log.js';
import { type Cell, type Table } from './table.js';
/** Refuses a table of merged values that says what such a table cannot. */
export declare function mergedFits(name: string, { merged, frontier, each, columns }: Table): void;
/**
 * The rows of one table. Between two questions it keeps what each entity came to, and when records only came since, it merges those in where the
 * archetype allows it. It keeps the names of the tiles and not the tiles.
 */
export declare class Values {
    private readonly table;
    private readonly archetype;
    private seen;
    private by;
    private rows;
    constructor(table: Table);
    of(parts: readonly Part[]): readonly (readonly Cell[])[];
    private merge;
}
