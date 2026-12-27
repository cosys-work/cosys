import { type KeyFor } from './deps.js';
/**
 * Who a device is, and how two of them agree on a key without either becoming a new secret.
 *
 * ADR-14 §2, first bullet: *"Identity is ours. The transport's key is derived from, or
 * certified by, the ADR-03 Ed25519 identity. A transport keypair never becomes a second root
 * secret."* That sentence has two halves and this module is both of them.
 *
 * **Derived** is the iroh case. An iroh endpoint id *is* an Ed25519 public key, so the
 * device's identity can be the endpoint — no second key exists to leak. Where a distinct
 * endpoint key is wanted (so that a rotation does not change who the patient is),
 * `deriveTransportSeed` produces one deterministically from the identity: the same phone
 * derives the same endpoint after a reinstall from backup, and losing the endpoint key loses
 * nothing the identity did not already hold.
 *
 * **Certified** is the Holepunch case. Hyperswarm and Hypercore mint their own keypairs and
 * will not accept ours, so the identity signs a statement naming the transport key; a peer
 * that dials that key checks the certificate before it believes the device is who it claims.
 *
 * The session key is neither. It is a fresh X25519 exchange per session, signed by the
 * identities, so a recording of yesterday's sync does not open with today's key and the
 * identity secret never touches the cipher.
 */
/** A device's identity: its per-install id and its Ed25519 keypair. */
export interface DeviceIdentity {
    /** ADR-02 §3's per-install id, carried on every row. Not secret, not a key. */
    readonly deviceId: string;
    /** The Ed25519 public key, 32 bytes. No other role's key fits here (PLAN M30-4 (b)). */
    readonly publicKey: KeyFor<'identity'>;
    /** The Ed25519 seed, 32 bytes. Secret. */
    readonly secretKey: KeyFor<'identity'>;
}
export declare const PUBLIC_KEY_BYTES = 32;
export declare const SIGNATURE_BYTES = 64;
export declare const SESSION_KEY_BYTES = 32;
/** The identity a 32-byte Ed25519 seed gives. Throws `TypeError` for a seed of any other length. */
export declare function identityFromSeed(deviceId: string, seed: Uint8Array): DeviceIdentity;
/**
 * A transport keypair's seed, derived from the identity.
 *
 * `label` separates one transport from another, so that the iroh endpoint key and a future
 * Hypercore key are different keys with the same root — a transport that is compromised does
 * not hand over the other.
 */
export declare function deriveTransportSeed(identity: DeviceIdentity, label: string): Uint8Array;
/** The identity's statement that a transport key is one of its own. */
export declare function certifyTransportKey(identity: DeviceIdentity, transportKey: Uint8Array): Uint8Array;
/**
 * Whether `certificate` is the identity's statement (`certifyTransportKey`) that `transportKey` is
 * its own. False for anything malformed; never throws.
 */
export declare function verifyTransportCertificate(identityKey: Uint8Array, transportKey: Uint8Array, certificate: Uint8Array): boolean;
/** One side's half of the handshake, before it is encoded. */
export interface HandshakeHalf {
    /** The sender's Ed25519 identity key, 32 bytes. */
    readonly identityKey: Uint8Array;
    /** The sender's fresh X25519 public key for this session, 32 bytes. */
    readonly ephemeralKey: Uint8Array;
    /** The random bytes the sender's sealed chunks take their nonces from. */
    readonly nonceBase: Uint8Array;
    /** The identity's Ed25519 signature (`signHello`) over the session id, ephemeral key and nonce base. */
    readonly signature: Uint8Array;
}
/** Signs one side's hello: its ephemeral key and nonce base, bound to `sessionId`. */
export declare function signHello(identity: DeviceIdentity, sessionId: string, ephemeralKey: Uint8Array, nonceBase: Uint8Array): Uint8Array;
/**
 * Whether a received hello is signed by the identity key it carries, for this `sessionId`. False
 * for wrong key or signature lengths or a bad signature; never throws.
 */
export declare function verifyHello(sessionId: string, half: HandshakeHalf): boolean;
/**
 * The two directional keys, from the exchange and the transcript.
 *
 * One key per direction, because `sealStream` numbers its chunks from zero and a nonce is
 * never reused under a key: two halves of one session sealing under the same key would
 * collide on chunk 0. The transcript hash is the salt, so the keys are bound to the exact
 * handshake bytes both sides saw — a mixed-and-matched pair of hellos derives different keys
 * and the first frame fails to open.
 */
export interface SessionKeys {
    /** Seals what this device sends. */
    readonly send: Uint8Array;
    /** Opens what the peer sends. */
    readonly receive: Uint8Array;
    /** The associated data for every sealed chunk in both directions. */
    readonly transcript: Uint8Array;
}
/**
 * Derives the session's two directional keys from this side's ephemeral X25519 secret, the peer's
 * ephemeral key and both encoded hellos. `isInitiator` picks which key is `send` and which is
 * `receive`, so the two sides get matching pairs.
 */
export declare function deriveSessionKeys(options: {
    readonly ephemeralSecret: Uint8Array;
    readonly peerEphemeralKey: Uint8Array;
    readonly initiatorHello: Uint8Array;
    readonly responderHello: Uint8Array;
    readonly isInitiator: boolean;
}): SessionKeys;
