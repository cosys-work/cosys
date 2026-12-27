/**
 * BIP-340 Schnorr signatures over secp256k1, for Nostr events (founder, 2026-10-24; ADR-03's
 * primitive table, ADR-22 §5 as amended). Nothing else in the apps signs with this curve: a
 * record row, a frame and an identity are Ed25519, and stay so.
 *
 * Keys are 32 bytes and public keys are x-only, 32 bytes, as BIP-340 and NIP-01 define them.
 * The signing randomness comes from this package's CSPRNG and is passed in, because `@noble`
 * left to itself reaches for `globalThis.crypto`, which Hermes does not have.
 *
 * @module
 */
/** Whether 32 bytes are a usable secp256k1 secret key: not zero, and below the group order. */
export declare function isSchnorrSecretKey(secretKey: Uint8Array): boolean;
/** The x-only public key for a secret key. */
export declare function schnorrPublicKey(secretKey: Uint8Array): Uint8Array;
/**
 * A 64-byte BIP-340 signature over `message`, which for Nostr is the 32-byte event id.
 * `auxRand` is for the BIP-340 test vectors; a caller leaves it out.
 */
export declare function schnorrSign(message: Uint8Array, secretKey: Uint8Array, auxRand?: Uint8Array): Uint8Array;
/** Whether `signature` is `publicKey`'s BIP-340 signature over `message`. Never throws. */
export declare function schnorrVerify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
