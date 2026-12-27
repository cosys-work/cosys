/**
 * The condenser, the first operator of MA (Matrix Algebra) in code: Baumann's COND, relational `γ`
 * with an aggregate, and a MAVEN view as a fold, as one thing (docs/design/seven-rings.md, ring 2).
 *
 * A condenser maps each record to a value and combines the values with a `Merge`. Its merge's
 * equations decide how much coordination it needs, which is CALM read off the algebra:
 *
 * - **free**: the merge is a join (commutative and idempotent), so the answer is the same in any
 *   delivery order with any repeats, and on any split of the log computed apart and combined.
 * - **once**: the merge is commutative but not idempotent (a sum), so each record counts once. A
 *   pen-only log keeps one record per id, so reading the log is enough; a stream of deliveries is
 *   deduplicated by id first.
 * - **sealed**: the merge depends on order, so the answer waits for a seal that fixes one.
 *
 * `split` is the co-computation property: two parties condense the parts they hold and combine the
 * answers, and get what one party condensing the whole log would.
 *
 * @module
 */
import { type Merge } from './archetype.js';
import { PenLog } from './log.js';
import type { Rec } from './macer.js';
import type { View } from './model.js';
/** How much coordination a condenser needs, from its merge's equations. */
export type Coordination = 'free' | 'once' | 'sealed';
/** A view that is a condenser: each record to a value, combined by a merge. */
export interface Condenser<A, B = unknown> extends View<A, B> {
    readonly merge: Merge<A>;
    /** The value one record contributes; `merge.empty` for a record it does not count. */
    readonly each: (r: Rec<B>) => A;
}
/** A condenser over the records of a log. */
export declare function cond<A, B = unknown>(name: string, merge: Merge<A>, each: (r: Rec<B>) => A): Condenser<A, B>;
/** What the condenser's merge says about coordination. */
export declare function coordination<A, B>(c: Condenser<A, B>): Coordination;
/** CALM, read off the merge: the condenser's answer needs no seal. */
export declare const condenserCoordinationFree: <A, B>(c: Condenser<A, B>) => boolean;
/** Reads a stream of deliveries as the condenser's coordination allows: repeats dropped unless free. */
export declare function condenseDeliveries<A, B>(c: Condenser<A, B>, delivered: readonly Rec<B>[]): A;
/** Condense two parts apart and combine the answers. The parts may share records. */
export declare function condenseApart<A, B>(c: Condenser<A, B>, left: PenLog<B>, right: PenLog<B>): A;
