/**
 * SHA-256 (one-shot and streaming), BLAKE3, HMAC-SHA256 and hex encoding.
 *
 * @module
 */
import { blake3 } from '@noble/hashes/blake3.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
/** Starts an incremental SHA-256. Feed it with `update`, then finish once with `digest` or `hex`. */
export function createSha256Stream() {
    const hash = sha256.create();
    let done = false;
    const assertOpen = () => {
        if (done)
            throw new Error('sha256 stream already finished');
    };
    const stream = {
        update(chunk) {
            assertOpen();
            hash.update(chunk);
            return stream;
        },
        digest() {
            assertOpen();
            done = true;
            return hash.digest();
        },
        hex() {
            return bytesToHex(stream.digest());
        },
    };
    return stream;
}
/** One-shot SHA-256, for things that are already small — a manifest, a row. */
export function sha256Bytes(data) {
    return sha256(data);
}
/** One-shot SHA-256, as lowercase hex. */
export function sha256Hex(data) {
    return bytesToHex(sha256(data));
}
/**
 * One-shot BLAKE3, 32 bytes: the content hash a MACER record is named by, as p2panda-core's `Hash`
 * and `nep-net`'s concept ids are (ADR-37 §8). The stewards' records in `docs/stewards/` are named
 * by it (PLAN M62-7).
 */
export function blake3Bytes(data) {
    return blake3(data);
}
/**
 * Hex both ways, behind the crypto seam (ADR-03 rule 1: no feature imports a `@noble` path).
 *
 * `hexToBytes` throws on anything that is not an even-length run of hex digits, which is the
 * behaviour callers want: a stored key that will not parse is a problem to raise, not one to
 * paper over with an empty array.
 */
export { bytesToHex, hexToBytes };
/**
 * HMAC-SHA256 (RFC 2104), the PIN verifier's MAC since 2026-09-24 (ADR-03 §5). One call, not
 * a stream: its inputs are a salt and a few digits.
 */
export function hmacSha256(key, message) {
    return hmac(sha256, key, message);
}
