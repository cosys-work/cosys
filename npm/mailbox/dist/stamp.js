/**
 * **The mailbox's receipt stamp** (ADR-37 §15 as amended 2027-01-01 in TApp, call B20): the service's
 * word that it held a frame's digest at a time on its own clock, signed with its own Ed25519 key.
 *
 * A sender asks for a stamp over the SHA-256 of a sealed frame before it deposits it, and keeps the
 * stamp beside the frame. The receiver checks it against the key the service's directory record names
 * and the digest of the frame it collected, and dates every row in the frame no later than the stamp:
 * a row its writer backdated is dated by when the mailbox first held it. The service reads nothing of
 * the frame; a stamp over any digest says only that somebody held those bytes by then.
 *
 * @module
 */
import { Buffer } from 'node:buffer';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
/** What a stamp's signature covers, before the digest and the time. */
export const STAMP_CONTEXT = 'cosys/mailbox-stamp/v1';
/** The most digests one request stamps. */
export const MAX_STAMPS_PER_REQUEST = 64;
const hex64 = /^[0-9a-f]{64}$/;
const hex128 = /^[0-9a-f]{128}$/;
// The DER wrappings of a raw Ed25519 seed and public key, so node's own crypto takes them.
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
/** The bytes a stamp's signature covers. */
export function stampMessage(digest, at) {
    return Buffer.from(`${STAMP_CONTEXT}\n${JSON.stringify([digest, at])}`, 'utf8');
}
export function createStamper(seed) {
    if (seed.length !== 32)
        throw new RangeError('a stamping key is a 32-byte Ed25519 seed');
    const privateKey = createPrivateKey({
        key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed)]),
        format: 'der',
        type: 'pkcs8',
    });
    const key = createPublicKey(privateKey)
        .export({ format: 'der', type: 'spki' })
        .subarray(SPKI_PREFIX.length)
        .toString('hex');
    return {
        key,
        stamp(digest, at) {
            return { digest, at, key, signature: sign(null, stampMessage(digest, at), privateKey).toString('hex') };
        },
    };
}
/** Whether `value` is a stamp over `digest` that verifies under `key`, the key the directory names. */
export function verifyMailboxStamp(value, digest, key) {
    if (typeof value !== 'object' || value === null)
        return false;
    const stamp = value;
    if (stamp.digest !== digest || stamp.key !== key || !hex64.test(key))
        return false;
    if (typeof stamp.at !== 'string' || Number.isNaN(Date.parse(stamp.at)))
        return false;
    if (typeof stamp.signature !== 'string' || !hex128.test(stamp.signature))
        return false;
    try {
        const publicKey = createPublicKey({
            key: Buffer.concat([SPKI_PREFIX, Buffer.from(key, 'hex')]),
            format: 'der',
            type: 'spki',
        });
        return verify(null, stampMessage(digest, stamp.at), publicKey, Buffer.from(stamp.signature, 'hex'));
    }
    catch {
        return false;
    }
}
/** The digests a `POST /stamp` body names, or null when it names none or any that is not one. */
export function stampRequestDigests(body) {
    const digests = typeof body === 'object' && body !== null ? body.digests : undefined;
    if (!Array.isArray(digests) || digests.length === 0 || digests.length > MAX_STAMPS_PER_REQUEST)
        return null;
    return digests.every((digest) => typeof digest === 'string' && hex64.test(digest)) ? digests : null;
}
