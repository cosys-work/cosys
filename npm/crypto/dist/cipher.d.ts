/**
 * ADR-03: XChaCha20-Poly1305 for the `.tappbak` container.
 *
 * It is an AEAD, so decryption either returns the exact plaintext or throws — there is no
 * "mostly decrypted" backup. `open` therefore doubles as the integrity check on a file
 * that has been sitting on an SD card or in a Drive folder since it was written.
 *
 * @module
 */
/**
 * Thrown by `open` when the key, nonce, associated data or tag do not verify. The message
 * never says which.
 */
export declare class DecryptionError extends Error {
    constructor();
}
/**
 * Encrypts, appending the Poly1305 tag. `associatedData` is authenticated but not
 * encrypted — the manifest is passed here, so a file whose recorded parameters have been
 * edited fails to open rather than decrypting to nonsense.
 */
export declare function seal(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array, associatedData?: Uint8Array): Uint8Array;
/** Decrypts and verifies. Throws `DecryptionError` on a wrong key, nonce, AAD or tag. */
export declare function open(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, associatedData?: Uint8Array): Uint8Array;
/** `open` for a caller that treats failure as an outcome rather than an exception. */
export declare function tryOpen(key: Uint8Array, nonce: Uint8Array, ciphertext: Uint8Array, associatedData?: Uint8Array): Uint8Array | null;
