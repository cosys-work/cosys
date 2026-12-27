/**
 * Who a post reaches (ADR-24 §2, Accepted 2026-10-22).
 *
 * **A cohort is a unit with a key of its own** (founder, F4): a family, a clinic's diabetes group.
 * Its members are the units it says are in it, each by a `paired_with` assertion the cohort's key
 * signed about the member (ADR-23 §5; the claim vocabulary is unchanged and carries no number).
 * So "post to my family" and "post to my clinic's group" are the same act with a different
 * `audience`, and a person is the degenerate cohort of one.
 *
 * **The author delivers.** A post to a cohort is sealed for each member the author knows to be in
 * it, from the membership assertions the author holds, and sent by the transports every other row
 * uses. Nothing relays it: ADR-15 §4 has a device forward only what it authored, and a cohort that
 * re-sent its members' posts would be forwarding. *Rejected:* a cohort mailbox that re-deposits
 * to its members (one deposit per post, but the cohort's holder would forward rows it did not
 * write, and would see who reads what).
 *
 * @module
 */
import type { SyncEntry } from '@cosys/record/row';
import { type AssertPayload } from '@cosys/record/schema/assert';
import type { RowView } from '@cosys/record/views';
import { type PostLookup } from './gate.js';
import { type AnyPostPayload } from './schema.js';
/**
 * The members of each cohort, from assertions already verified (`@cosys/peer`'s
 * `verifyAssertion`): every `paired_with` a cohort's key signed about a unit's key, inside its
 * dates, and not since revoked. A cohort is any signer of one; this function does not decide whose
 * cohorts to believe, the caller does by which assertions it passes.
 *
 * **A membership ends by a revocation** (founder, 2026-10-22, ADR-24 call 5): a `revoked`
 * assertion signed by the same cohort key, whose `subject` is the `paired_with` row. Any holder of
 * the cohort's key signs one; nothing expires on its own.
 *
 * **A cohort whose key was rotated has no members** (founder, 2026-11-11; ADR-24 §2 as amended):
 * see `retiredCohorts`.
 */
export declare function cohortMembers(verified: readonly {
    readonly id: string;
    readonly payload: AssertPayload;
}[], now?: number): ReadonlyMap<string, ReadonlySet<string>>;
/**
 * Every unit each cohort has ever named in a `paired_with`, revoked or not, by cohort key. This is
 * who hears about the cohort's membership: a member who was removed is told by the revocation, so
 * the list it is sent to must still name them.
 */
export declare function cohortUnits(verified: readonly {
    readonly payload: AssertPayload;
}[]): ReadonlyMap<string, ReadonlySet<string>>;
/**
 * A cohort's membership row: a `paired_with` or a `revoked` some key signed, or null.
 *
 * **A membership names units and nothing else**: every ref of a `paired_with` is a `subject` by
 * key. A patient's pairing with a bridge is a `paired_with` too, but it names the foreign subject
 * as an `origin` (`bridgePairingAssertion`), and read as a membership it would make the bridge a
 * member of a "cohort" keyed by the patient, and route the patient's posts to it.
 */
export declare function membershipOf(row: Pick<SyncEntry, 'kind' | 'payload'>): AssertPayload | null;
/** A family member's naming of themselves, as `namingOf` reads it. */
export interface Naming {
    /** The member, who signed it about themselves. */
    readonly member: string;
    /** The family it is for, by cohort key. */
    readonly family: string;
    /** The name, or empty when the member cleared it. */
    readonly name: string;
    readonly payload: AssertPayload;
}
/**
 * A family member's own name (ADR-24 §2 call 7, accepted 2026-12-17; PLAN S4b): a `named_as` its
 * signer made about themselves, for one family, or null. Its signature is the reader's to check
 * (`verifyAssertion`); this reads the shape only.
 */
export declare function namingOf(row: Pick<SyncEntry, 'kind' | 'payload'>): Naming | null;
/**
 * Whether `peer` is in the audience, by its own key or as a member of a cohort in it, or wrote
 * the row: an author's other device holds what the author wrote, as it holds the rest of the log.
 */
export declare function reaches(payload: AnyPostPayload, peer: string, cohorts: ReadonlyMap<string, ReadonlySet<string>>): boolean;
/**
 * What `audienceRoute` needs to route rows to one peer: the peer, the sender, the cohorts it
 * knows and its store.
 */
export interface AudienceRouteOptions {
    /** The peer this view is for, by identity key. */
    readonly peer: string;
    /** The sending account's own key: the author whose posts it sends. */
    readonly self: string;
    /** The sending install's device id: a version it wrote of someone else's post is its to send. */
    readonly device: string;
    /** The cohorts the sender knows, with their members (`cohortMembers`). */
    readonly cohorts: ReadonlyMap<string, ReadonlySet<string>>;
    /**
     * The cohorts whose key this account holds, with every unit each has named (`cohortUnits`).
     * Their membership rows go to those units; a membership this account only received stays here.
     */
    readonly holds?: ReadonlyMap<string, ReadonlySet<string>>;
    /**
     * The family whose members' own names this account passes on (ADR-15 §4 as amended 2026-12-17;
     * PLAN S4b): the patient's own family, on her own account, and on no other account. Absent, none.
     */
    readonly passesNamesOf?: string | null;
    /** The sender's store, for the gate. */
    readonly lookup: PostLookup & {
        /** A row this store holds, for the retraction of one. */
        rowOf(id: string): Pick<SyncEntry, 'kind' | 'payload'> | undefined;
    };
    /** The sha256 of every attachment a row carries. */
    attachmentsOf(entryId: string): readonly string[];
}
/**
 * The route a row of this modality takes to one peer, around the view the peer's grant gives it.
 *
 * A post, a reaction or a reshare goes to this peer when the peer is in its audience and the row
 * passes the gate, and to nobody otherwise, whatever the grant says.
 *
 * **Only what this account wrote leaves it** (ADR-15 §4): a post whose author is this account, or
 * a version this install wrote of a post someone else began, as a collaborator does. A family
 * member's post that landed here is never sent on, so a post reaches the people its author can
 * reach and no one through anyone else. A cohort's membership rows go to the units the cohort has
 * named, from the account that holds its key and from nowhere else. A retraction of one goes
 * where the row it retracts went: the audience of that row, and not a full-view peer who never
 * had it, which would otherwise learn that a post existed. Every other row is the inner view's
 * to decide, as the clinic's reply route leaves them (`@tapp/record`'s `clinic-rows.ts`).
 *
 * **A post's files go wherever the post goes** (founder, 2026-10-22, ADR-24 §4 item 1; built
 * 2026-10-30, PLAN M26-2): the route answers `rowAttachments` yes for a row of this modality it
 * sends, so a post's photograph reaches a cohort member whose grant, or lack of one, carries no
 * attachments. The gate has already held the post to its own files (ADR-24 §3). Every other row
 * keeps the inner view's answer, per row if it has one and per view if not.
 */
export declare function audienceRoute(options: AudienceRouteOptions, inner: RowView): RowView;
/**
 * The cohorts whose key has been rotated (founder, 2026-11-11; ADR-24 §2 as amended): each signer of
 * a verified `rotated` that names another key. A retired cohort has no members. A former holder
 * still has the old key and could sign a membership under it at any date it likes, so none counts,
 * whatever date it carries; the members kept are the ones the rotating holder re-signed under the
 * new key.
 */
export declare function retiredCohorts(verified: readonly {
    readonly payload: AssertPayload;
}[]): ReadonlySet<string>;
/** The key each rotated cohort was rotated to, by its old key. */
export declare function cohortSuccessors(verified: readonly {
    readonly payload: AssertPayload;
}[]): ReadonlyMap<string, string>;
