/**
 * What a reader outside SQL gives back, and the filters its readers share. What only grows is
 * `settled`. What a later record could take back is `as-held`, and names the records it was read from.
 *
 * @module
 */
import type { HeldCut } from '@cosys/prismql';
import { type Lost, type Part, type Readable } from '../kernel/log.js';
import type { Tile } from '../kernel/tile.js';
import { type Json } from './json.js';
import { type RowsOf } from './table.js';
export declare const SUPERSEDES = "supersedes";
/** An answer that no later record takes back. More may be added to it. */
export interface Settled<T> extends Lost {
    readonly standing: 'settled';
    /** Only grows, but for what came from a record in `redacted` or `moved`. */
    readonly value: T;
}
/** An answer from the records held here, which a later one may change. `cut` names what it was read from. */
export interface AsHeld<T> extends Lost {
    readonly standing: 'as-held';
    readonly value: T;
    readonly cut: HeldCut;
}
export declare const settled: <T>(value: T, parts: readonly RowsOf[]) => Settled<T>;
export declare const lostOf: (log: Readable, concept: string) => Promise<Lost>;
export declare const asHeld: <T>(value: T, parts: readonly RowsOf[]) => AsHeld<T>;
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
/**
 * Which version of the data to read. An answer from the current one is as held, since a correction that
 * comes later takes something out of it.
 */
export interface Current {
    /** Leaves out what another record of the concept supersedes, such as a reading that was corrected. */
    readonly current?: boolean;
    /** Reads only what is stamped at or before this, corrections too, so the answer is the one of that time. */
    readonly asOf?: number;
}
export type Now = Current & {
    readonly current: true;
};
export type AnyVersion = Current & {
    readonly current?: false;
};
/**
 * The records of a concept that another of it supersedes. All of it is looked through: a correction may be
 * stamped later than what it corrects, be about another entity, or have been redacted since. While the
 * corrections are the same ones, so is the set.
 */
export declare function superseded(log: Readable, concept: string, asOf?: number): Promise<ReadonlySet<string>>;
/** The parts without the rows of these records. The set may not change after. */
export declare const without: (parts: readonly Part[], old: ReadonlySet<string>) => Part[];
/** As `among`, of the version asked for. */
export declare function amongNow(log: Readable, concept: string, f: Among & Current): Promise<Part[]>;
/** Parts read one after another as one set of records, each once. */
export declare function together(parts: readonly Part[]): Part[];
/** The answer with the standing that its version gives it. */
export declare const standing: <T>(q: Current, value: T, parts: readonly RowsOf[]) => Settled<T> | AsHeld<T>;
