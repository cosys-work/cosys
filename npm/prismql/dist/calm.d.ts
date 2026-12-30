/**
 * What a request needs before its answer may stand, by Complete CALM (Hellerstein 2026, arXiv
 * 2602.09435 v6, Theorem 2): answers agree on every device exactly when more records only ever
 * extend an answer. The input grows by inclusion of records, and each answer has an order that says
 * what extending it means (`answerExtends`).
 *
 * A request that is not monotone needs a commitment, and there are three kinds, the paper's three
 * recurring patterns: **order** concurrent records, **choose** one of competing values, and
 * **close** an input, so that a record outside the cut no longer counts.
 *
 * This is read off the request and the schema alone, never off a store, so no backend can change it.
 *
 * @module
 */
import { type Model, type Schema } from './schema.js';
import { type ReadRequest } from './request.js';
/** What a commitment settles: which records count (`close`), which value holds (`choose`), or in what order they count (`order`). */
export type CommitmentKind = 'close' | 'choose' | 'order';
/** Whether a read's answer can stand by itself (`free`), or waits for a commitment, and why. */
export type Need = {
    readonly standing: 'free';
} | {
    readonly standing: 'commitment';
    readonly kind: CommitmentKind;
    readonly why: string;
};
/** What a read needs before its answer may stand. */
export declare function needOf(schema: Schema, r: ReadRequest): Need;
/** Which way a running sum of the field moves: `1` up, `-1` down, `null` either way. */
export declare function signOf(m: Model, field: string): 1 | -1 | null;
/** What a read touches: its concepts, and its entities when the filter names them. */
export interface Scope {
    readonly concepts: readonly string[];
    readonly entities: readonly string[] | null;
}
/** The concepts whose rows a read shows or tests. */
export declare function conceptsRead(schema: Schema, r: ReadRequest): Set<string>;
/** The concepts a read touches, and its entities when its filter names them. */
export declare function scopeOf(schema: Schema, r: ReadRequest): Scope;
/** Whether a close over `outer` settles a read of `inner`. */
export declare const covers: (outer: Scope, inner: Scope) => boolean;
/**
 * The order on free answers: whether `b` says everything `a` said. A list of rows grows by
 * inclusion and is matched by row (its order is presentation); an unheld record (`null`) says
 * nothing; `atLeast` only rises and `atMost` only falls; everything else stays equal.
 */
export declare function answerExtends(a: unknown, b: unknown): boolean;
