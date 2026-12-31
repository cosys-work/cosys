/**
 * Vectors of a concept that is larger than memory. Of each tile there is a note with a sketch of its vectors, which takes a
 * tenth of the room, and the vectors themselves lie in small notes beside it. A sketch says that a vector cannot be nearer
 * than so far, so a search reads only those that may be near enough, and misses none.
 *
 * @module
 */
import { type Readable } from '../kernel/log.js';
import { type Tile } from '../kernel/tile.js';
import { type RowsOf } from './table.js';
import { type Hit, type VectorQuery } from './vectors.js';
/** What a reader wants to know of each row beside its vector, such as which record it was made from. */
export interface Label {
    readonly name: string;
    readonly of: (tile: Tile, at: number) => string;
}
export interface FarHit extends Hit {
    readonly label: string;
}
/** Either the nearest, all of them measured or only the likeliest, or all within a distance. */
export type Want = {
    readonly k: number;
    readonly measure?: number;
} | {
    readonly distance: number;
};
/**
 * Searches by the notes, or gives `null` when the concept fits in memory or keeps none. With a `label`, only the rows whose
 * label passes `test` are looked at.
 */
export declare function searchFar(log: Readable, q: VectorQuery, want: Want, label?: Label, test?: (label: string) => boolean): Promise<{
    readonly found: FarHit[];
    readonly parts: RowsOf[];
} | null>;
