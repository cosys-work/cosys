import { bytesToHex, ed25519, fromBase64, toBase64, utf8 } from './deps.js';
import { verifyTransportCertificate } from './identity.js';
import { environment } from './environment.js';
import { OPERATOR_ID } from './operator-directory.js';
import { verifyRotation } from './account/rotation.js';
import { withoutTrailingSlashes } from './server-url.js';
import { depositorEntries } from './couch/pair.js';
/**
 * Fields a record signed before 2026-10-30 may carry, which nothing reads any more (see the note
 * in `DirectoryRecord`). Kept in the signed bytes when present so such a record still verifies.
 */
const LEGACY_FIELDS = ['nostr', 'nostrProof'];
/** The record without the fields nothing reads any more. */
function withoutLegacy(record) {
    const copy = { ...record };
    for (const field of LEGACY_FIELDS)
        delete copy[field];
    return copy;
}
/** The bytes a record's signature covers: the record, canonically, without the signature. */
function recordBytes(record) {
    const legacy = record;
    return utf8(JSON.stringify({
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
        // In her order, not sorted: the first is where she listens.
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
        ...(legacy.nostr === undefined ? {} : { nostr: legacy.nostr }),
        ...(legacy.nostrProof === undefined ? {} : { nostrProof: legacy.nostrProof }),
        updatedAt: record.updatedAt,
    }));
}
/** A record's `movedTo`: a rotation that verifies, from the record's own key. */
function movedFrom(row, identity) {
    if (typeof row !== 'object' || row === null)
        return false;
    const rotation = row;
    try {
        return rotation.from === identity && verifyRotation(rotation);
    }
    catch {
        return false;
    }
}
/** A record's `operators`: one to eight distinct entry ids. */
function operatorIdsOk(ids) {
    return (Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length <= 8 &&
        ids.every((id) => typeof id === 'string' && OPERATOR_ID.test(id)) &&
        new Set(ids).size === ids.length);
}
/**
 * Signs a record with the device's identity key. The `identity` and `mailbox` fields are filled in
 * from the key, so a device cannot sign a record naming another identity's mailbox.
 *
 * `deposits`, and the members of each group, are given as identity keys in hex. What is signed is an
 * entry for each (`couch/pair.ts`), so a record never carries the keys. A key no mailbox could be made
 * for is left out.
 */
export function signDirectoryRecord(identity, record) {
    const full = {
        ...record,
        deposits: depositorEntries(identity, record.deposits),
        ...(record.groups === undefined
            ? {}
            : {
                groups: Object.fromEntries(Object.entries(record.groups).map(([id, members]) => [
                    id,
                    depositorEntries(identity, members),
                ])),
            }),
        identity: bytesToHex(identity.publicKey),
        mailbox: `mbx-${bytesToHex(identity.publicKey)}`,
    };
    return { record: full, signature: toBase64(ed25519.sign(recordBytes(full), identity.secretKey)) };
}
/**
 * Checks a record end to end before anything acts on it.
 *
 * Three things have to hold, and all three are about the same question — did the identity
 * itself say this? The signature must verify under the key the record claims to describe; the
 * mailbox name must be the one that key derives (so a record cannot point a sender at someone
 * else's database); and the mailbox key must carry the identity's own certificate, which is
 * what ADR-15 §2 means by "certified mailbox key".
 */
export function verifyDirectoryRecord(signed) {
    const { record, signature } = signed;
    if (!/^[0-9a-f]{64}$/.test(record.identity))
        return false;
    if (record.mailbox !== `mbx-${record.identity}`)
        return false;
    if (record.operators !== undefined && !operatorIdsOk(record.operators))
        return false;
    if (record.onTopics !== undefined && record.onTopics !== true)
        return false;
    if (record.movedTo !== undefined && !movedFrom(record.movedTo, record.identity))
        return false;
    let identityKey;
    let mailboxKey;
    let certificate;
    let signatureBytes;
    try {
        identityKey = Uint8Array.from(record.identity.match(/../g).map((b) => parseInt(b, 16)));
        mailboxKey = fromBase64(record.mailboxKey);
        certificate = fromBase64(record.mailboxCertificate);
        signatureBytes = fromBase64(signature);
    }
    catch {
        return false;
    }
    if (!verifyTransportCertificate(identityKey, mailboxKey, certificate))
        return false;
    try {
        return ed25519.verify(signatureBytes, recordBytes(record), identityKey);
    }
    catch {
        return false;
    }
}
/** A directory lookup or publish that failed, or a record that was refused; the message says which. */
export class DirectoryError extends Error {
    constructor(message) {
        super(message);
        this.name = 'DirectoryError';
    }
}
/** A client for the directory server: looks peers' records up and publishes this device's own. */
export function createDirectoryClient(options) {
    const server = withoutTrailingSlashes(options.server);
    const doFetch = options.fetch ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? 15_000;
    const maxAgeMs = options.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000;
    const now = options.now ?? (() => environment().now());
    const client = {
        async lookup(identityKey) {
            return (await client.lookupWithEntries(identityKey)).record;
        },
        /** Looks a peer up and refuses anything it cannot verify. Never returns a bad record. */
        async lookupWithEntries(identityKey) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            let payload;
            try {
                const response = await doFetch(`${server}/directory/${bytesToHex(identityKey)}`, {
                    signal: controller.signal,
                    headers: { accept: 'application/json' },
                });
                if (!response.ok)
                    throw new DirectoryError('the directory has no record for that peer');
                payload = await response.json();
            }
            finally {
                clearTimeout(timer);
            }
            const signed = payload;
            if (typeof signed?.signature !== 'string' || typeof signed?.record !== 'object') {
                throw new DirectoryError('the directory returned something that is not a record');
            }
            if (signed.record.identity !== bytesToHex(identityKey)) {
                throw new DirectoryError('the directory answered about a different peer');
            }
            if (!verifyDirectoryRecord(signed)) {
                throw new DirectoryError('that record is not signed by the identity it describes');
            }
            // A stale record is how a withholding directory pins a peer to a rotated key.
            // One dated ahead would outlive every newer record, so the clock is bounded both ways, as
            // widely: a phone whose clock runs fast is met as one whose clock runs slow is.
            const age = now() - Date.parse(signed.record.updatedAt);
            if (!Number.isFinite(age) || age > maxAgeMs) {
                throw new DirectoryError('that record is too old to act on');
            }
            if (age < -maxAgeMs)
                throw new DirectoryError('that record is dated too far ahead');
            const beside = payload.entries;
            return {
                record: withoutLegacy(signed.record),
                // At most what a record may name, and only a list: the rest is the reader's to verify.
                entries: Array.isArray(beside) ? beside.slice(0, 8) : [],
            };
        },
        /** Publishes this device's own record. The server stores what it cannot forge. */
        async publish(identity, record, entries = []) {
            const signed = signDirectoryRecord(identity, record);
            // The same deadline as `lookup`. Without one, a PUT whose connection died mid-request (a
            // relay or service restart, `adb reverse` dropping on a USB blip) waited until the OS gave
            // up, 52 minutes on the Galaxy M16, and every sync run queued behind it (sitting 4,
            // 2026-10-08). A publish is the first network call of a run, so its stall was the run's.
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const response = await doFetch(`${server}/directory/${bytesToHex(identity.publicKey)}`, {
                    method: 'PUT',
                    signal: controller.signal,
                    headers: { 'content-type': 'application/json' },
                    body: JSON.stringify(entries.length === 0 ? signed : { ...signed, entries }),
                });
                if (!response.ok)
                    throw new DirectoryError('the directory would not take the record');
                return signed;
            }
            finally {
                clearTimeout(timer);
            }
        },
        /** The revocations the service holds, as it sent them; nothing here believes any of them. */
        async revoked() {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            let payload;
            try {
                const response = await doFetch(`${server}/directory/revoked`, {
                    signal: controller.signal,
                    headers: { accept: 'application/json' },
                });
                if (!response.ok)
                    throw new DirectoryError('the directory did not answer with its revocations');
                payload = await response.json();
            }
            finally {
                clearTimeout(timer);
            }
            const statements = payload?.statements;
            if (!Array.isArray(statements)) {
                throw new DirectoryError('the directory answered with something that is not a list');
            }
            return statements;
        },
        async catalogueIndex() {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            try {
                const response = await doFetch(`${server}/catalogue/index`, {
                    signal: controller.signal,
                    headers: { accept: 'application/json' },
                });
                if (!response.ok)
                    throw new DirectoryError('the directory did not answer with its index');
                const payload = (await response.json());
                return payload?.index ?? null;
            }
            finally {
                clearTimeout(timer);
            }
        },
    };
    return client;
}
