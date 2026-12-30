/**
 * Standard base64 (RFC 4648 alphabet, `=` padding) in plain TypeScript, so the encoding does
 * not depend on the runtime's `btoa` or `atob`.
 *
 * @module
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** The six bits of each character, by its code, and 64 for one that is not in the alphabet. */
const BITS = new Uint8Array(128).fill(64);
for (let i = 0; i < ALPHABET.length; i++)
    BITS[ALPHABET.charCodeAt(i)] = i;
/**
 * Base64 without depending on a platform `btoa`: Hermes and Node disagree about what is
 * available, and the DB key must encode identically on both.
 */
export function toBase64(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const b0 = bytes[i] ?? 0;
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];
        const triple = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
        out += ALPHABET[(triple >> 18) & 63];
        out += ALPHABET[(triple >> 12) & 63];
        out += b1 === undefined ? '=' : ALPHABET[(triple >> 6) & 63];
        out += b2 === undefined ? '=' : ALPHABET[triple & 63];
    }
    return out;
}
/**
 * The inverse. Needed wherever bytes round-trip through JSON — the PIN verifier's salt
 * and hash, and the `.tappbak` manifest (ADR-03 §3). Throws on input that is not
 * base64, because a silently-wrong decode of a salt is a verifier that never matches.
 */
export function fromBase64(text) {
    let length = text.length;
    while (length > 0 && text.charCodeAt(length - 1) === 0x3d)
        length--;
    // A character that is not base64 sets a bit of one of these. They are looked at once, at the end.
    let codes = 0;
    let wrong = 0;
    const bitsAt = (i) => {
        const code = text.charCodeAt(i);
        const bits = BITS[code & 127];
        codes |= code;
        wrong |= bits;
        return bits;
    };
    const out = new Uint8Array((length * 3) >> 2);
    let at = 0;
    let i = 0;
    for (; i + 4 <= length; i += 4) {
        const four = (bitsAt(i) << 18) | (bitsAt(i + 1) << 12) | (bitsAt(i + 2) << 6) | bitsAt(i + 3);
        out[at++] = four >> 16;
        out[at++] = four >> 8;
        out[at++] = four;
    }
    const [a, b, c] = [0, 1, 2].map((k) => (i + k < length ? bitsAt(i + k) : 0));
    if (length - i > 1)
        out[at++] = (a << 2) | (b >> 4);
    if (length - i > 2)
        out[at++] = (b << 4) | (c >> 2);
    if (codes > 127 || (wrong & 64) !== 0)
        throw new TypeError('not base64');
    return out;
}
