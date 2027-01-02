/**
 * The record a person publishes about themselves, and the check that they signed it.
 *
 * The service acts on a record: its `deposits` say who may write to its owner, and its `groups` who may
 * share a mailbox. So a record is verified before it is stored, and again before it allows anything.
 * The bytes are `recordBytes` in `@cosys/peer`'s `directory.ts`, exactly: a change there is one here.
 *
 * @module
 */
import { Buffer } from 'node:buffer';
import { verify } from 'node:crypto';
import { ed25519PublicKeyFromHex } from "./tokens.js";
const OPERATOR_ID = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const hex64 = /^[0-9a-f]{64}$/;
const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
/** An intake: a group the record names, and offered digests with an end. */
function isIntake(value, groups) {
    if (typeof value !== 'object' || value === null)
        return false;
    const intake = value;
    if (typeof intake.group !== 'string' || !/^[0-9a-f]{1,32}$/.test(intake.group))
        return false;
    if (!Array.isArray(groups?.[intake.group]))
        return false;
    return (Array.isArray(intake.offers) &&
        intake.offers.every((offer) => hex64.test(offer?.digest ?? '') &&
            typeof offer.until === 'string' &&
            !Number.isNaN(Date.parse(offer.until))));
}
/** A record's `operators`: one to eight distinct ids. */
function isOperatorIds(ids) {
    return (Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length <= 8 &&
        ids.every((id) => typeof id === 'string' && OPERATOR_ID.test(id)) &&
        new Set(ids).size === ids.length);
}
/** The bytes a record's owner signs. */
export function directoryRecordBytes(record) {
    return Buffer.from(JSON.stringify({
        identity: record.identity,
        mailbox: record.mailbox,
        mailboxKey: record.mailboxKey,
        mailboxCertificate: record.mailboxCertificate,
        endpoint: record.endpoint,
        deposits: [...record.deposits].sort(),
        groups: Object.fromEntries(Object.entries(record.groups ?? {})
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([id, members]) => [id, [...members].sort()])),
        ...(record.intake === undefined
            ? {}
            : {
                intake: {
                    group: record.intake.group,
                    offers: [...record.intake.offers]
                        .sort((a, b) => (a.digest < b.digest ? -1 : a.digest > b.digest ? 1 : 0))
                        .map((offer) => ({
                        digest: offer.digest,
                        until: offer.until,
                        ...(offer.reusable === true ? { reusable: true } : {}),
                    })),
                },
            }),
        ...(record.operators === undefined ? {} : { operators: [...record.operators] }),
        ...(record.onTopics === true ? { onTopics: true } : {}),
        ...(record.movedTo === undefined
            ? {}
            : {
                movedTo: {
                    id: record.movedTo.id,
                    from: record.movedTo.from,
                    to: record.movedTo.to,
                    at: record.movedTo.at,
                    fromSignature: record.movedTo.fromSignature,
                    toSignature: record.movedTo.toSignature,
                },
            }),
        ...(record.nostr === undefined ? {} : { nostr: record.nostr }),
        ...(record.nostrProof === undefined ? {} : { nostrProof: record.nostrProof }),
        updatedAt: record.updatedAt,
    }), 'utf8');
}
/** Whether `{ record, signature }` was signed by the identity it describes. Never throws. */
export function verifySignedRecord(signed) {
    const { record, signature } = (signed ?? {});
    if (typeof record !== 'object' || record === null)
        return false;
    if (!hex64.test(record.identity ?? ''))
        return false;
    if (record.mailbox !== `mbx-${record.identity}`)
        return false;
    if (record.nostr !== undefined && !hex64.test(record.nostr))
        return false;
    // Both or neither, and hex. No record is written with them any more; an old one's signature
    // covers them, so it is still held.
    if ((record.nostr === undefined) !== (record.nostrProof === undefined))
        return false;
    if (record.nostrProof !== undefined && !/^[0-9a-f]{128}$/.test(record.nostrProof))
        return false;
    if (!isStringArray(record.deposits))
        return false;
    if (record.groups !== undefined) {
        if (typeof record.groups !== 'object' || record.groups === null)
            return false;
        if (!Object.values(record.groups).every(isStringArray))
            return false;
    }
    if (record.intake !== undefined && !isIntake(record.intake, record.groups))
        return false;
    if (record.operators !== undefined && !isOperatorIds(record.operators))
        return false;
    if (record.onTopics !== undefined && record.onTopics !== true)
        return false;
    if (typeof signature !== 'string')
        return false;
    try {
        return verify(null, directoryRecordBytes(record), ed25519PublicKeyFromHex(record.identity), Buffer.from(signature, 'base64'));
    }
    catch {
        return false;
    }
}
