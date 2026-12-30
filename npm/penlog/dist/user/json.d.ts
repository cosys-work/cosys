/** Patterns over JSON bodies. @module */
import type { Tile } from '../kernel/tile.js';
/** A value that JSON can hold. */
export type Json = string | number | boolean | null | readonly Json[] | {
    readonly [k: string]: Json;
};
/** Whether a value holds a pattern, as `@>` does in Postgres: each key of an object, each item of a list. */
export declare function holds(value: unknown, pattern: Json): boolean;
/** The plain values of a pattern by path: each is checked in a packed column before a body is built. */
export declare function leaves(pattern: Json, path: string, out: [string, Json][]): [string, Json][];
/** Tests one row of a tile, building its body only when its packed columns allow a match. */
export declare function matches(pattern: Json): (tile: Tile, at: number) => boolean;
