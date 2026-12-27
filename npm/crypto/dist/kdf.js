/**
 * ADR-03: Argon2id, for two different jobs that must never share a key.
 *
 * - the **backup passphrase** becomes the container key;
 * - the **PIN** becomes a verifier with its own salt.
 *
 * §5 is explicit that the PIN never derives the database key: that stays 32 random bytes
 * in `expo-secure-store`. Keeping the two derivations in one place makes the separation
 * visible rather than incidental.
 *
 * @module
 */
import { argon2id, argon2idAsync } from '@noble/hashes/argon2.js';
import { assertArgon2idParams, DEFAULT_ARGON2ID_PARAMS, KEY_BYTES, } from './params.js';
function inputs(secret, salt, options) {
    const params = options.params ?? DEFAULT_ARGON2ID_PARAMS;
    assertArgon2idParams(params);
    if (salt.length < 8)
        throw new TypeError('argon2id salt must be at least 8 bytes');
    return {
        secret,
        salt,
        opts: {
            m: params.m,
            t: params.t,
            p: params.p,
            dkLen: options.keyLength ?? KEY_BYTES,
            ...(options.onProgress ? { onProgress: options.onProgress } : {}),
            asyncTick: options.tickMs ?? 10,
        },
    };
}
/**
 * The derivation the app uses. Async so the JS thread is released periodically: a
 * one-shot cost of a second or three must not look like a hang (ADR-03 §Consequences).
 */
export async function deriveKey(secret, salt, options = {}) {
    const { secret: password, salt: s, opts } = inputs(secret, salt, options);
    return argon2idAsync(password, s, opts);
}
/**
 * The same derivation, synchronously. Test vectors and the Vitest round-trips use it;
 * nothing on a screen should, because it blocks.
 */
export function deriveKeySync(secret, salt, options = {}) {
    const { secret: password, salt: s, opts } = inputs(secret, salt, options);
    return argon2id(password, s, opts);
}
