/**
 * Access as relation tuples on the record hypergraph (ADR-44): Zanzibar's model, with abilities,
 * checked by a bounded walk over records the way the Horn clause `is_authorized(subject, action,
 * resource)` reads.
 *
 * - **A tuple is a record.** A `grant@1` record says `object#relation@subject`, and names the object
 *   and subject as incidences (ADR-23 §1), roles `object` and `subject`. A subject is a key
 *   (`key:K`) or a userset (`team:T#member`), so groups nest.
 * - **Rewrite rules are data.** A `Namespace` gives each relation of a type its rule: the tuples
 *   written for it (`this`), another relation of the same object (`computed`), a relation reached
 *   through a tuple (`tupleToUserset`), and unions and intersections of those. There is no
 *   exclusion: "allowed unless" reads an absence, which needs a seal (CIC Proposition 28).
 * - **Grants compose without coordination.** Every rule is monotone in the tuples, so adding grants
 *   never turns a yes into a no, on any replica, in any order.
 * - **Revocation is a positive record.** A `grant@1` record with a `retracts` ref retracts the
 *   grant it names: one concept, two kinds of record, as Care's `grant` and `revoke` are. And an `epoch@1` record for an object starts a new epoch: a grant that names an
 *   older epoch of its object stops counting, and so does one naming an epoch not yet started.
 *   vt's admin records are such epochs.
 * - **Every replica gives one verdict for one record.** `check` reads the log as of a cut (ADR-37
 *   §14), so a record is judged at its own stamp, and two replicas holding the same records agree.
 * - **The walk is bounded.** Rewrites recurse to at most `depth` steps and a cycle ends the branch.
 *
 * Thresholds ("two of three officers") are not access rules: they stay seal rules (`seal.ts`), by
 * the founder's call of 12 Dec 2026. Conditions on a grant (a period, kinds, attachments) stay in
 * the view that projects what a grant lets through, by the founder's call of the same day.
 *
 * @module
 */
import { PenLog } from './log.js';
import type { Rec, Relation } from './macer.js';
/** The concept of a relation tuple and of its retraction: one concept, two kinds of record. */
export declare const GRANT = "grant@1";
export declare const EPOCH = "epoch@1";
/** A subject: a key, or the set of subjects holding `relation` on `object`. */
export type Subject = {
    readonly key: string;
} | {
    readonly object: string;
    readonly relation: string;
};
/** `object#relation@subject`, a relation tuple's body. `epoch` is the epoch record it belongs to. */
export interface Tuple {
    readonly object: string;
    readonly relation: string;
    readonly subject: Subject;
    readonly epoch?: string;
}
/** An epoch of an object: from its stamp, grants naming an older epoch of the object stop counting. */
export interface Epoch {
    readonly object: string;
}
/** How a relation is computed from tuples. */
export type Rewrite = {
    readonly this: true;
} | {
    readonly computed: string;
} | {
    readonly tupleToUserset: {
        readonly tupleset: string;
        readonly computed: string;
    };
} | {
    readonly union: readonly Rewrite[];
} | {
    readonly intersection: readonly Rewrite[];
};
/** An object's type is the part of its name before the colon: `authority:A` is an `authority`. */
export declare const typeOf: (object: string) => string;
/** Each type's relations and their rules. A relation a type does not name is `{ this: true }`. */
export type Namespace = Readonly<Record<string, Readonly<Record<string, Rewrite>>>>;
declare const subjectName: (s: Subject) => string;
/** A grant record's refs: the object and the subject as incidences. */
export declare const grantRefs: (t: Tuple) => Relation[];
/** The tuples a log holds as of `asOf`: grants not retracted, in their object's current epoch. */
export declare function tuplesOf(log: PenLog<unknown>, asOf?: number): readonly Tuple[];
export interface CheckOptions {
    /** Judge as of this record time (ADR-37 §14). Defaults to the whole log. */
    readonly asOf?: number;
    /** The most rewrite steps a walk takes. Defaults to 16. */
    readonly depth?: number;
}
/**
 * Whether `key` holds `relation` on `object`: `is_authorized(key, relation, object)`. Monotone in
 * the grants the log holds; revocation is a retracting `grant@1` or an `epoch@1` record.
 */
export declare function check(log: PenLog<unknown>, ns: Namespace, key: string, relation: string, object: string, options?: CheckOptions): boolean;
/** A grant record, for tests and for apps writing tuples. The id function is the caller's. */
export declare function grantRecord(t: Tuple, author: string, stamp: number, idOf: (content: Omit<Rec<Tuple>, 'id'>) => string): Rec<Tuple>;
/** The subject a tuple names, as text: `key:K` or `object#relation`. */
export { subjectName };
