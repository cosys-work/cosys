import { assertPayloadSchema } from '@cosys/record/schema/assert';
import { cohortKeyOf } from './cohort-key.js';
import { isPostKind } from './kinds.js';
import { postGateProblems } from './gate.js';
import { audienceOf, authorOf, parsePostPayload } from './schema.js';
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
export function cohortMembers(verified, now = Date.now()) {
    const revoked = new Set();
    for (const { payload } of verified) {
        if (payload.assertion.claim !== 'revoked')
            continue;
        for (const ref of payload.assertion.refs) {
            if (ref.role === 'subject' && ref.kind === 'entry')
                revoked.add(`${payload.signer} ${ref.to}`);
        }
    }
    const retired = retiredCohorts(verified);
    const members = new Map();
    for (const { id, payload } of verified) {
        const { signer, assertion } = payload;
        if (assertion.claim !== 'paired_with')
            continue;
        if (retired.has(signer))
            continue;
        if (revoked.has(`${signer} ${id}`))
            continue;
        if (Date.parse(assertion.validFrom) > now)
            continue;
        if (assertion.validUntil !== undefined && Date.parse(assertion.validUntil) <= now)
            continue;
        for (const ref of assertion.refs) {
            if (ref.role !== 'subject' || ref.kind !== 'key')
                continue;
            const set = members.get(signer) ?? new Set();
            set.add(ref.to);
            members.set(signer, set);
        }
    }
    return members;
}
/**
 * Every unit each cohort has ever named in a `paired_with`, revoked or not, by cohort key. This is
 * who hears about the cohort's membership: a member who was removed is told by the revocation, so
 * the list it is sent to must still name them.
 */
export function cohortUnits(verified) {
    const named = new Map();
    for (const { payload } of verified) {
        if (payload.assertion.claim !== 'paired_with')
            continue;
        for (const ref of payload.assertion.refs) {
            if (ref.role !== 'subject' || ref.kind !== 'key')
                continue;
            const set = named.get(payload.signer) ?? new Set();
            set.add(ref.to);
            named.set(payload.signer, set);
        }
    }
    return named;
}
/**
 * A cohort's membership row: a `paired_with` or a `revoked` some key signed, or null.
 *
 * **A membership names units and nothing else**: every ref of a `paired_with` is a `subject` by
 * key. A patient's pairing with a bridge is a `paired_with` too, but it names the foreign subject
 * as an `origin` (`bridgePairingAssertion`), and read as a membership it would make the bridge a
 * member of a "cohort" keyed by the patient, and route the patient's posts to it.
 */
export function membershipOf(row) {
    if (row.kind !== 'assert')
        return null;
    let json;
    try {
        json = JSON.parse(row.payload);
    }
    catch {
        return null;
    }
    const parsed = assertPayloadSchema.safeParse(json);
    if (!parsed.success)
        return null;
    const { claim, refs } = parsed.data.assertion;
    if (claim === 'revoked')
        return parsed.data;
    if (claim !== 'paired_with' && claim !== 'rotated')
        return null;
    return refs.every((ref) => ref.role === 'subject' && ref.kind === 'key') ? parsed.data : null;
}
/**
 * A family member's own name (ADR-24 §2 call 7, accepted 2026-12-17; PLAN S4b): a `named_as` its
 * signer made about themselves, for one family, or null. Its signature is the reader's to check
 * (`verifyAssertion`); this reads the shape only.
 */
export function namingOf(row) {
    if (row.kind !== 'assert')
        return null;
    let json;
    try {
        json = JSON.parse(row.payload);
    }
    catch {
        return null;
    }
    const parsed = assertPayloadSchema.safeParse(json);
    if (!parsed.success)
        return null;
    const { claim, refs, name } = parsed.data.assertion;
    if (claim !== 'named_as' || name === undefined)
        return null;
    const member = refs.find((ref) => ref.role === 'subject')?.to;
    const family = refs.find((ref) => ref.role === 'peer')?.to;
    if (member !== parsed.data.signer || family === undefined)
        return null;
    return { member, family, name, payload: parsed.data };
}
/**
 * Whether `peer` is in the audience, by its own key or as a member of a cohort in it, or wrote
 * the row: an author's other device holds what the author wrote, as it holds the rest of the log.
 */
export function reaches(payload, peer, cohorts) {
    if (authorOf(payload) === peer)
        return true;
    return audienceOf(payload).some((unit) => unit === peer || cohorts.get(unit)?.has(peer) === true);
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
export function audienceRoute(options, inner) {
    const addressedHere = (row, id, writtenBy) => {
        if (!isPostKind(row.kind))
            return false;
        const payload = parsePostPayload(row.kind, row.payload);
        if (payload === null)
            return false;
        if (authorOf(payload) !== options.self && writtenBy !== options.device)
            return false;
        if (postGateProblems(row, options.attachmentsOf(id), options.lookup).length > 0)
            return false;
        return reaches(payload, options.peer, options.cohorts);
    };
    return {
        name: inner.name,
        attachments: inner.attachments,
        rowAttachments(row) {
            if (isPostKind(row.kind))
                return addressedHere(row, row.id, row.deviceId);
            return inner.rowAttachments?.(row);
        },
        // What the inner view puts beside its rows (a lab's entry, `labForwardRoute`); a post has nothing.
        companion(row) {
            return isPostKind(row.kind) ? undefined : inner.companion?.(row);
        },
        project(row) {
            if (isPostKind(row.kind))
                return addressedHere(row, row.id, row.deviceId) ? row : null;
            if (row.kind === 'tombstone' && row.targetId !== null) {
                const retracted = options.lookup.rowOf(row.targetId);
                if (retracted !== undefined && isPostKind(retracted.kind)) {
                    return addressedHere(retracted, row.targetId, row.deviceId) ? row : null;
                }
            }
            // A cohort's key handed to one member (ADR-24 §2 as amended 2026-11-11) goes to that member
            // alone, from the install that wrote it, while this account still holds the cohort.
            const handOver = cohortKeyOf(row);
            if (handOver !== null)
                return handOver.member === options.peer &&
                    row.deviceId === options.device &&
                    options.holds?.has(handOver.cohort) === true
                    ? row
                    : null;
            // A family member's own name (PLAN S4b) goes to the rest of that family: from the member,
            // and from the patient's account, which passes it on unchanged and still signed by the member
            // (ADR-15 §4 as amended 2026-12-17). No other account sends one on, and no grant carries it.
            const naming = namingOf(row);
            if (naming !== null) {
                if (naming.member === options.peer)
                    return null;
                if (options.cohorts.get(naming.family)?.has(options.peer) !== true)
                    return null;
                if (naming.member === options.self)
                    return row;
                return options.passesNamesOf === naming.family ? row : null;
            }
            const membership = membershipOf(row);
            if (membership !== null) {
                const named = options.holds?.get(membership.signer);
                if (named !== undefined)
                    return named.has(options.peer) ? row : null;
            }
            return inner.project(row);
        },
    };
}
/**
 * The cohorts whose key has been rotated (founder, 2026-11-11; ADR-24 §2 as amended): each signer of
 * a verified `rotated` that names another key. A retired cohort has no members. A former holder
 * still has the old key and could sign a membership under it at any date it likes, so none counts,
 * whatever date it carries; the members kept are the ones the rotating holder re-signed under the
 * new key.
 */
export function retiredCohorts(verified) {
    return new Set(cohortSuccessors(verified).keys());
}
/** The key each rotated cohort was rotated to, by its old key. */
export function cohortSuccessors(verified) {
    const next = new Map();
    for (const { payload } of verified) {
        if (payload.assertion.claim !== 'rotated')
            continue;
        const to = payload.assertion.refs.find((ref) => ref.role === 'subject' && ref.kind === 'key');
        if (to !== undefined && to.to !== payload.signer)
            next.set(payload.signer, to.to);
    }
    return next;
}
