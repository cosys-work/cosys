/**
 * Commitments as signed records. A commitment is a `commitment@1` record that says what is settled;
 * each signer's agreement is an `attest@1` record that cosigns it. Both are appended like any
 * record, so agreeing travels the way everything else does, and it counts by the concept's seal rule.
 *
 * Two commitments on one subject conflict when no answer could follow both. A signer never attests
 * to both sides of a conflict (`Engine.attest`), and a rule needs more than half of its signers, so
 * at most one side ever counts while signers keep that promise.
 *
 * @module
 */
import { type Rec, type SealRule } from '@cosys/meta';
import type { Scope } from './calm.js';
import { type Schema } from './schema.js';
import type { Scalar } from './request.js';
/** What a commitment says, by its kind. */
export type CommitmentBody = 
/** Only the records in `cut` count for reads under `name`. */
{
    readonly kind: 'close';
    readonly name: string;
    readonly concepts: readonly string[];
    readonly entities: readonly string[] | null;
    readonly cut: readonly string[];
}
/** Of the records claiming `value`, `winner` holds it. */
 | {
    readonly kind: 'choose';
    readonly concept: string;
    readonly field: string;
    readonly value: Scalar;
    readonly winner: string;
}
/** The entries of one entity, in the order they apply. A longer order extends a shorter one. */
 | {
    readonly kind: 'order';
    readonly concept: string;
    readonly entity: string;
    readonly cut: readonly string[];
};
/** What a commitment settles. Two commitments with one subject are about the same question. */
export declare function subjectOf(b: CommitmentBody): string;
/** Whether following `b` also follows `a`: the same commitment, or a longer order that begins as it. */
export declare function follows(b: CommitmentBody, a: CommitmentBody): boolean;
/** Whether two commitments on one subject cannot both hold. */
export declare const conflicts: (a: CommitmentBody, b: CommitmentBody) => boolean;
/** The concepts that a commitment settles. */
export declare const conceptsOf: (b: CommitmentBody) => readonly string[];
/** The rules a commitment must meet: the seal of every concept it settles. `null` if one has none. */
export declare function rulesOf(schema: Schema, b: CommitmentBody): readonly SealRule[] | null;
/** The keys that may sign under a seal rule. */
export declare const signersOf: (r: SealRule) => readonly string[];
/** Why a body is no commitment under this schema, or `null`. */
export declare function commitmentRefusal(schema: Schema, x: unknown): string | null;
/** The concepts and entities that a close covers. */
export declare const scopeOfClose: (b: Extract<CommitmentBody, {
    kind: "close";
}>) => Scope;
/** What the records about one subject say: its commitments, and who attested to each. */
export interface Ballot {
    readonly commitments: readonly Rec<CommitmentBody>[];
    readonly attests: readonly {
        readonly by: string;
        readonly at: number;
        readonly body: CommitmentBody;
    }[];
}
/** The commitments among these records, and the attestations to each. */
export declare function ballotOf(records: readonly Rec[]): Ballot;
/**
 * The commitments that count, longest order first. An attestation counts for its own commitment and
 * for every shorter order it begins with. More than one conflicting commitment here means a signer
 * broke its promise.
 */
export declare function counting(schema: Schema, ballot: Ballot): readonly Rec<CommitmentBody>[];
