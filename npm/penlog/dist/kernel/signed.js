/**
 * What a sealed log signs, and how it checks it. An author is named by an Ed25519 public key, so any
 * device can check a record with nothing else at hand. Who is behind a key is for the caller's door.
 *
 * The signed bytes are deterministic CBOR, never the record's JSON.
 *
 * @module
 */
import { CBOR } from '@cosys/cbor';
import { bytesToHex, hexToBytes, sha256Hex, sign, signingPublicKey, verifySignature, } from '@cosys/crypto';
/** Signs with an Ed25519 secret key held in memory, as `generateSigningKey` makes it. */
export const signerOf = (secretKey) => ({
    author: bytesToHex(signingPublicKey(secretKey)),
    sign: (message) => sign(message, secretKey),
});
export const HEX = /^[0-9a-f]{64}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** Text that UTF-8 can hold. Half a surrogate pair would be signed as another character. */
export const isText = (s) => decoder.decode(encoder.encode(s)) === s;
function list(items) {
    const out = CBOR.Array();
    for (const x of items)
        out.add(x);
    return out;
}
/** What can be read of a record, and what it carries, as the bytes to sign. */
export const messageOf = (label, r, ...carried) => list([
    CBOR.String(label),
    CBOR.String(r.concept),
    CBOR.Bytes(hexToBytes(r.author)),
    CBOR.Int(r.stamp),
    list(r.refs.map((x) => list([CBOR.String(x.role), CBOR.String(x.target)]))),
    ...carried,
]).encode();
/** The id of a signed record. The signature is in it, so one id never stands for two records. */
export const signedId = (message, signature) => sha256Hex(CBOR.Array().add(CBOR.Bytes(message)).add(CBOR.Bytes(signature)).encode());
/**
 * Whether the author signed this. Libraries disagree about odd signatures, so ZIP-215 decides here and in Rust. A `native` check may only be stricter than that. Its yes is taken, and its no or its error is asked again.
 */
export function isSigned(author, message, signature, native) {
    const key = hexToBytes(author);
    try {
        if (native?.(signature, message, key) === true)
            return true;
    }
    catch {
        // Not an answer.
    }
    return verifySignature(signature, message, key);
}
