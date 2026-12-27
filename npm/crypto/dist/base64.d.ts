/**
 * Standard base64 (RFC 4648 alphabet, `=` padding) in plain TypeScript, so the encoding does
 * not depend on the runtime's `btoa` or `atob`.
 *
 * @module
 */
/**
 * Base64 without depending on a platform `btoa`: Hermes and Node disagree about what is
 * available, and the DB key must encode identically on both.
 */
export declare function toBase64(bytes: Uint8Array): string;
/**
 * The inverse. Needed wherever bytes round-trip through JSON — the PIN verifier's salt
 * and hash, and the `.tappbak` manifest (ADR-03 §3). Throws on input that is not
 * base64, because a silently-wrong decode of a salt is a verifier that never matches.
 */
export declare function fromBase64(text: string): Uint8Array;
