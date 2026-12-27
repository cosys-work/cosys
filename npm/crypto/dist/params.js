/**
 * ADR-03 §3: **the container is self-describing.** The manifest records the algorithm
 * ids, the Argon2id parameters, the salt, the nonce and a format version, and restore
 * reads the parameters out of the file it is restoring — it never assumes today's
 * defaults. Changing parameters must not orphan an existing backup.
 *
 * That is why these are values in a record rather than constants read at the call site.
 *
 * @module
 */
/** Algorithm ids as they appear in a `.tappbak` manifest. */
export const KDF_ALGORITHM = 'argon2id';
/** The cipher id a `.tappbak` manifest records. */
export const CIPHER_ALGORITHM = 'xchacha20poly1305';
/** The hash id a `.tappbak` manifest records. */
export const HASH_ALGORITHM = 'sha256';
/** Symmetric key length, in bytes. */
export const KEY_BYTES = 32;
/** XChaCha20-Poly1305 nonce length, in bytes. */
export const NONCE_BYTES = 24;
/** KDF salt length, in bytes. */
export const SALT_BYTES = 16;
/** Poly1305 tag, appended to the ciphertext by the AEAD. */
export const TAG_BYTES = 16;
/**
 * The full Argon2id cost (m = 32 MiB, t = 3, p = 1), used for the backup passphrase and as
 * the `deriveKey` default.
 */
export const DEFAULT_ARGON2ID_PARAMS = { m: 32 * 1024, t: 3, p: 1 };
/**
 * **The PIN verifier uses its own, lighter parameters.** ADR-03 (Proposed) argues the
 * case; ADR-03 §Revisit triggers is what requires the change:
 *
 * > "Measured Argon2id derivation on the reference device exceeds ~5 s at m = 32 MiB —
 * > step the parameters down, record the measurement…"
 *
 * Measured 2026-09-16 on the `tapp-ref` emulator (API 31, x86_64, 4 GB): **38 435 ms** at
 * `DEFAULT_ARGON2ID_PARAMS`, from the app's own `pin.set { ms }` record. That is twelve
 * times the revisit threshold, and it is not a one-shot cost the way ADR-03
 * §Consequences assumes — the PIN is verified on **every unlock**, so a patient checking
 * their sugar four times a day would wait two and a half minutes for the privilege.
 *
 * Why lighter is defensible here, and only here: a four-digit PIN carries about thirteen
 * bits of entropy. An attacker holding the verifier enumerates all ten thousand candidates
 * whatever the KDF costs, so the KDF buys hours, not security. What actually protects the
 * record is that the verifier lives inside the SQLCipher database, whose key is thirty-two
 * random bytes in the Android Keystore and is never derived from the PIN (ADR-03 §5).
 *
 * The **backup passphrase keeps the full parameters**. It is human-chosen, it defends a
 * file that leaves the device, and it is paid once with a progress indicator — which is
 * the case ADR-03 §4 was actually reasoning about.
 *
 * Re-measure on the Galaxy M16 before the pilot; the emulator is not the device.
 */
export const PIN_ARGON2ID_PARAMS = { m: 8 * 1024, t: 1, p: 1 };
/**
 * Bounds on what will be honoured when reading a manifest. A backup file is untrusted
 * input: a manifest claiming `m = 4 GiB` is not a parameter, it is a denial of service on
 * a 4 GB phone, and one claiming `t = 0` is not Argon2id at all.
 */
const LIMITS = {
    m: { min: 8, max: 512 * 1024 },
    t: { min: 1, max: 16 },
    p: { min: 1, max: 4 },
};
/** Thrown by `assertArgon2idParams` when a parameter is not an integer inside its bounds. */
export class InvalidParametersError extends Error {
    /**
     * Creates the error with a message naming the parameter.
     *
     * @param message Names the parameter, its allowed range and the value received.
     */
    constructor(message) {
        super(message);
        this.name = 'InvalidParametersError';
    }
}
/** Validates parameters read from a manifest, or from anywhere else. */
export function assertArgon2idParams(params) {
    for (const key of ['m', 't', 'p']) {
        const value = params[key];
        const { min, max } = LIMITS[key];
        if (!Number.isInteger(value) || value < min || value > max) {
            throw new InvalidParametersError(`argon2id parameter ${key} must be an integer in [${min}, ${max}], got ${String(value)}`);
        }
    }
}
