/**
 * Natural transformations on both sides (ADR-41 §5, call M3).
 *
 * On instances: a `Translation` maps one schema's records to another's, keeps relations (so it keeps
 * composition), and must commute with views: `T(view(L)) = view′(T(L))`. A translation both parties
 * co-signed carries a back-map; one without is lossy and read only as a view (ADR-37 §6 as amended).
 *
 * On models: two handlers of one effect theory are interchangeable when they give equal views for
 * every log (handler independence). Swapping a store or a transport is such a map.
 *
 * @module
 */
import type { Rec } from './macer.js';
import { PenLog } from './log.js';
import { type View } from './model.js';
/** A translation from one party's concepts to another's: a natural transformation on records (ADR-41 §5). */
export interface Translation<A = unknown, B = unknown> {
    readonly name: string;
    /** Concept keys of the source mapped to concept keys of the target. */
    readonly concepts: Readonly<Record<string, string>>;
    /** Maps one record's body. The id, author, stamp and entity carry over; relations map by `role`. */
    readonly body: (concept: string, body: A) => B;
    /** Maps a relation role; identity when absent. */
    readonly role?: (role: string) => string;
    /** The back-map, present only when both parties co-signed it. */
    readonly back?: Translation<B, A>;
}
/** A translation with no back-map: its facts are the translating party's, read only as a view. */
export declare const isLossy: <A, B>(t: Translation<A, B>) => boolean;
/** Apply a translation to one record; `null` for a concept it does not map. */
export declare function translate<A, B>(t: Translation<A, B>, r: Rec<A>): Rec<B> | null;
/** Apply a translation to a log, dropping records of concepts it does not map. */
export declare function translateLog<A, B>(t: Translation<A, B>, log: PenLog<A>): PenLog<B>;
/**
 * Naturality on one log: reading `before` then mapping the answer equals translating the log then
 * reading `after`.
 */
export declare function commutes<A, B, X, Y>(t: Translation<A, B>, before: View<X, A>, after: View<Y, B>, mapAnswer: (x: X) => Y, log: PenLog<A>): boolean;
/** Round trip, for a co-signed translation: `back(T(r)) = r` for every mapped record. */
export declare function roundTrips<A, B>(t: Translation<A, B>, log: PenLog<A>): boolean;
/** Handler independence on one log: the two views agree. */
export declare const sameView: <T, B>(a: View<T, B>, b: View<T, B>, log: PenLog<B>) => boolean;
/** The records of `log` whose concept `t` does not map: what `translateLog` drops. */
export declare function complementOf<A, B>(t: Translation<A, B>, log: PenLog<A>): PenLog<A>;
/**
 * Put: a log of the target schema written back through a co-signed translation, over a source log
 * whose unmapped records it keeps. Throws for a translation with no back-map, or for a record the
 * back-map does not map.
 */
export declare function putLog<A, B>(t: Translation<A, B>, view: PenLog<B>, over: PenLog<A>): PenLog<A>;
/** GetPut on one log: putting back what was read changes nothing, `put(get(L), L) = L`. */
export declare function getPut<A, B>(t: Translation<A, B>, log: PenLog<A>): boolean;
/** PutGet on one view and log: reading what was put gives it back, `get(put(V, L)) = V`. */
export declare function putGet<A, B>(t: Translation<A, B>, view: PenLog<B>, over: PenLog<A>): boolean;
/**
 * Injectivity on one log, the law of a read-only translation: two mapped records that differ in
 * anything but their id still differ once translated, so a signature over the old bytes names one
 * translated record.
 */
export declare function injective<A, B>(t: Translation<A, B>, log: PenLog<A>): boolean;
/**
 * One concept's body map as a payload lens, in the shape `@cosys/record`'s versions use
 * (`upgrade`, `downgrade`, `loses`), so the ADR-02 lens-law kit checks a MACER translation's bodies
 * too. `upgrade` is the translation, `downgrade` its back-map. Needs a co-signed translation.
 */
export declare function bodyLens<A extends object, B extends object>(t: Translation<A, B>, concept: string): {
    readonly kind: string;
    readonly upgrade: (a: A) => B;
    readonly downgrade: (b: B) => A;
    readonly loses: readonly string[];
};
