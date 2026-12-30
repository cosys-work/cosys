/**
 * Which values a tile may hold, in a few bytes for each: a Bloom filter. A search reads it before the
 * tile, and leaves out a tile that cannot match. It can say yes wrongly, and never no.
 *
 * @module
 */
/** A plain value at a path in a body: the value itself, or one item of a list there. */
export interface Clue {
    readonly path: string;
    readonly value: string | number | boolean | null;
    readonly item: boolean;
}
/**
 * The clues in a body, or in a pattern to look for. Those of a pattern are all among those of any body
 * that holds it. Keys that a path could be misread by give none.
 */
export declare function cluesOf(value: unknown): Clue[];
/** A filter over these bodies. */
export declare function filterOf(bodies: Iterable<unknown>): Uint8Array;
/** Whether a tile with this filter may have a record with all of these. */
export declare function mayMatch(filter: Uint8Array, clues: readonly Clue[]): boolean;
