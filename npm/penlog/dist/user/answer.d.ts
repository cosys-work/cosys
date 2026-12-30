/**
 * What a reader outside SQL gives back, and the filters its readers share. What only grows is
 * `settled`. What a later record could take back is `as-held`, and names the records it was read from.
 *
 * @module
 */
import type { HeldCut } from '@cosys/prismql';
import type { Lost, Part, Readable } from '../kernel/log.js';
import type { Tile } from '../kernel/tile.js';
import { type Json } from './json.js';
export interface Settled<T> extends Lost {
    readonly standing: 'settled';
    /** Only grows, but for what came from a record in `redacted` or `moved`. */
    readonly value: T;
}
export interface AsHeld<T> extends Lost {
    readonly standing: 'as-held';
    readonly value: T;
    readonly cut: HeldCut;
}
export declare const settled: <T>(value: T, parts: readonly Part[]) => Settled<T>;
export declare const lostOf: (log: Readable, concept: string) => Promise<Lost>;
export declare const asHeld: <T>(value: T, parts: readonly Part[]) => AsHeld<T>;
export declare function rowsIn(parts: readonly Part[]): Generator<readonly [Tile, number]>;
/** Which records to read. None of it can turn a settled answer into one that is taken back. */
export interface Among {
    readonly entity?: string | readonly string[];
    /** Stamps from here up to and with `to`. */
    readonly from?: number;
    readonly to?: number;
    /** What the body holds, as in `containing`. */
    readonly where?: Json;
}
/** A concept's tiles, with only the rows that pass. */
export declare function among(log: Readable, concept: string, f: Among): Promise<Part[]>;
