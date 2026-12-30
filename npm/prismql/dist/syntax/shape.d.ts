/**
 * What the syntaxes share: a request with what its answer is made into, and the part of a row a call asked for.
 *
 * @module
 */
import type { Request } from '../request.js';
/** What a query is held to at compile time when it is refused: a type nothing has, which says why. */
export interface No<Why extends string> {
    readonly refused: Why;
}
/** A call read into PrismQL: the request that is run, and what its answer is turned into. */
export interface Asked {
    readonly request: Request;
    readonly answer: (value: unknown) => unknown;
}
/** The columns and relations of a row that were asked for. */
export interface Part {
    /** `null` for every column. */
    readonly columns: ReadonlySet<string> | null;
    readonly relations: Readonly<Record<string, Part>>;
}
export declare const WHOLE: Part;
export declare function partOf(row: unknown, part: Part): unknown;
/** The `include` that reads every relation a part names. */
export declare function includeOf(part: Part): Record<string, unknown> | undefined;
/** Drops the keys that hold `undefined`. */
export declare const present: (x: Record<string, unknown>) => Record<string, unknown>;
type Filter = Readonly<Record<string, unknown>>;
/**
 * One filter that asks all of these. They are laid into one object where no key repeats, so that a
 * read of one entity still says so at the top, which is what a close and a bounded sum look at.
 */
export declare function all(parts: readonly Filter[]): Filter;
export {};
