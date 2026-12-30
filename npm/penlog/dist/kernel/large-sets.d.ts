/**
 * Comparing sets too large to send, such as the records that two devices hold. `orderOf`
 * compares two sets that are both here. This asks another device about its set, in three steps, each
 * taken only when the one before did not settle it:
 *
 * 1. One hash over each set tells whether they are the same.
 * 2. When much differs, each side sends a Bloom filter of its set, about ten bits for an id. An id the
 *    filter does not know is certainly missing there. One it knows may still be missing, about once in a hundred.
 * 3. Ranges of ids are compared by their hashes, and only those that differ are split. This finds exactly
 *    what is left, so a filter's mistake never stands.
 *
 * Neither set may change while it is compared, which holds for a `LargeSet` and for a snapshot's ids.
 *
 * @module
 */
import type { Order } from './order.js';
/**
 * The size of a set and a hash of it. Two sets with the same digest are the same, and nothing more has to be
 * asked.
 */
export interface LargeSetHead {
    readonly size: number;
    /** One hash over the whole set. */
    readonly digest: string;
}
/** What a set holds of the ids whose hashes begin alike. */
export interface LargeSetRange {
    readonly count: number;
    readonly digest: string;
}
/** Another device's set. The app carries the questions and answers, and decides who may ask. */
export interface LargeSetSource {
    head(): Promise<LargeSetHead>;
    /** The ids that a filter certainly does not know, and a filter of this set. */
    unknownTo(filter: Uint8Array): Promise<{
        readonly ids: readonly string[];
        readonly filter: Uint8Array;
    }>;
    /** What is held under each beginning of a hash, in the order asked. */
    ranges(beginnings: readonly string[]): Promise<readonly LargeSetRange[]>;
    /** The ids under each beginning, which is asked only of ranges that differ and hold few. */
    idsUnder(beginnings: readonly string[]): Promise<readonly (readonly string[])[]>;
}
/** What two sets do not share. An id that both hold is in neither list. */
export interface LargeSetDifference {
    /** Ids only this side has. */
    readonly mine: readonly string[];
    /** Ids only the other side has. */
    readonly theirs: readonly string[];
}
/** A set of ids made ready to be compared. Another device may ask it questions. */
export declare class LargeSet implements LargeSetSource {
    private readonly items;
    private constructor();
    static of(ids: Iterable<string>): LargeSet;
    get size(): number;
    has(id: string): boolean;
    head(): Promise<LargeSetHead>;
    /** @internal */
    filter(): Uint8Array;
    /** The ids that a filter certainly does not know. @internal */
    notIn(filter: Uint8Array): string[];
    unknownTo(filter: Uint8Array): Promise<{
        ids: string[];
        filter: Uint8Array;
    }>;
    ranges(beginnings: readonly string[]): Promise<LargeSetRange[]>;
    idsUnder(beginnings: readonly string[]): Promise<string[][]>;
    /** This set with some ids added and others left out. @internal */
    changed(add: ReadonlySet<string>, leave: ReadonlySet<string>): LargeSet;
    /** @internal */
    idsIn(beginning: string): string[];
    /** @internal */
    range(beginning: string): {
        count: number;
        digest: string;
    };
    private within;
    /** The first item whose hash is not below this. */
    private from;
}
/**
 * Exactly what each of two large sets has that the other lacks. It costs about what differs, and not what
 * the sets hold, once they are large. For two sets that are both here and small, compare them directly.
 */
export declare function differenceOfLargeSets(mine: LargeSet, theirs: LargeSetSource): Promise<LargeSetDifference>;
/** How this large set stands to another device's, as `orderOf` says it. It stops once they are known to be apart. */
export declare function orderOfLargeSets(mine: LargeSet, theirs: LargeSetSource): Promise<Order>;
