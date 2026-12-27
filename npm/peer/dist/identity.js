import { asKey, concatBytes, ed25519, hkdfSha256, sha256, utf8, x25519 } from './deps.js';
const HELLO_CONTEXT = utf8('tapp-peer/hello/v1');
const TRANSPORT_CONTEXT = utf8('tapp-peer/transport-cert/v1');
const TRANSPORT_SEED_INFO = utf8('tapp-peer/transport-seed/v1');
const SESSION_INFO = 'tapp-peer/session/v1';
export const PUBLIC_KEY_BYTES = 32;
export const SIGNATURE_BYTES = 64;
export const SESSION_KEY_BYTES = 32;
/** The identity a 32-byte Ed25519 seed gives. Throws `TypeError` for a seed of any other length. */
export function identityFromSeed(deviceId, seed) {
    if (seed.length !== 32)
        throw new TypeError('an identity seed is 32 bytes');
    return {
        deviceId,
        publicKey: asKey('identity', ed25519.getPublicKey(seed)),
        secretKey: asKey('identity', seed),
    };
}
/**
 * A transport keypair's seed, derived from the identity.
 *
 * `label` separates one transport from another, so that the iroh endpoint key and a future
 * Hypercore key are different keys with the same root — a transport that is compromised does
 * not hand over the other.
 */
export function deriveTransportSeed(identity, label) {
    return hkdfSha256(identity.secretKey, TRANSPORT_SEED_INFO, utf8(label), 32);
}
/** The identity's statement that a transport key is one of its own. */
export function certifyTransportKey(identity, transportKey) {
    return ed25519.sign(concatBytes([TRANSPORT_CONTEXT, transportKey]), identity.secretKey);
}
/**
 * Whether `certificate` is the identity's statement (`certifyTransportKey`) that `transportKey` is
 * its own. False for anything malformed; never throws.
 */
export function verifyTransportCertificate(identityKey, transportKey, certificate) {
    if (certificate.length !== SIGNATURE_BYTES)
        return false;
    try {
        return ed25519.verify(certificate, concatBytes([TRANSPORT_CONTEXT, transportKey]), identityKey);
    }
    catch {
        return false;
    }
}
/** What the signature covers: the ephemeral key and the nonce base, bound to this session. */
function helloTranscript(sessionId, ephemeralKey, nonceBase) {
    return concatBytes([HELLO_CONTEXT, utf8(sessionId), ephemeralKey, nonceBase]);
}
/** Signs one side's hello: its ephemeral key and nonce base, bound to `sessionId`. */
export function signHello(identity, sessionId, ephemeralKey, nonceBase) {
    return ed25519.sign(helloTranscript(sessionId, ephemeralKey, nonceBase), identity.secretKey);
}
/**
 * Whether a received hello is signed by the identity key it carries, for this `sessionId`. False
 * for wrong key or signature lengths or a bad signature; never throws.
 */
export function verifyHello(sessionId, half) {
    if (half.identityKey.length !== PUBLIC_KEY_BYTES)
        return false;
    if (half.ephemeralKey.length !== PUBLIC_KEY_BYTES)
        return false;
    if (half.signature.length !== SIGNATURE_BYTES)
        return false;
    try {
        return ed25519.verify(half.signature, helloTranscript(sessionId, half.ephemeralKey, half.nonceBase), half.identityKey);
    }
    catch {
        return false;
    }
}
/**
 * Derives the session's two directional keys from this side's ephemeral X25519 secret, the peer's
 * ephemeral key and both encoded hellos. `isInitiator` picks which key is `send` and which is
 * `receive`, so the two sides get matching pairs.
 */
export function deriveSessionKeys(options) {
    const shared = x25519.getSharedSecret(options.ephemeralSecret, options.peerEphemeralKey);
    const transcript = sha256(concatBytes([options.initiatorHello, options.responderHello]));
    const key = (role) => hkdfSha256(shared, transcript, utf8(`${SESSION_INFO}/${role}`), SESSION_KEY_BYTES);
    const initiator = key('initiator');
    const responder = key('responder');
    return options.isInitiator
        ? { send: initiator, receive: responder, transcript }
        : { send: responder, receive: initiator, transcript };
}
