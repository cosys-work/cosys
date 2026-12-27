import { bytesToHex, concatBytes, ed25519, fromBase64, hexToBytes, hkdfSha256, seal, sha256, toBase64, tryOpen, utf8, x25519, } from './deps.js';
import { environment } from './environment.js';
const INFO = utf8('cosys/cohort-key/v1');
const SEED_BYTES = 32;
const NONCE_BYTES = 24;
const KEY_BYTES = 32;
const HEX_KEY = /^[0-9a-f]{64}$/;
/** What the seal is bound to: the cohort and the member, so it cannot be moved to another. */
const boundTo = (cohort, member) => utf8(`cohort-key/v1:${cohort}:${member}`);
function sealingKey(shared, ephemeral, memberX, cohort, member) {
    const salt = sha256(concatBytes([ephemeral, memberX, boundTo(cohort, member)]));
    return hkdfSha256(shared, salt, INFO, KEY_BYTES);
}
/** Seals a cohort's seed for one member. `member` is their identity key, hex. */
export function sealCohortKey(cohortSeed, member) {
    if (cohortSeed.length !== SEED_BYTES)
        throw new TypeError('a cohort seed is 32 bytes');
    if (!HEX_KEY.test(member))
        throw new TypeError('a member is a 32-byte key, hex');
    const cohort = bytesToHex(ed25519.getPublicKey(cohortSeed));
    const memberX = x25519.fromEd25519Public(hexToBytes(member));
    const ephemeral = x25519.keygen(environment().random(32));
    const nonce = environment().random(NONCE_BYTES);
    const key = sealingKey(x25519.getSharedSecret(ephemeral.secretKey, memberX), ephemeral.publicKey, memberX, cohort, member);
    return {
        v: 1,
        cohort,
        member,
        ephemeral: bytesToHex(ephemeral.publicKey),
        nonce: bytesToHex(nonce),
        sealed: toBase64(seal(key, nonce, cohortSeed, boundTo(cohort, member))),
    };
}
/**
 * The cohort's seed, when `identity` is the member it was sealed to, it opens, and the seed derives
 * the cohort it names; null otherwise. Never throws on what came off the wire.
 */
export function openCohortKey(handOver, identity) {
    try {
        const member = bytesToHex(identity.publicKey);
        if (handOver.v !== 1 || handOver.member !== member || !HEX_KEY.test(handOver.cohort))
            return null;
        const ephemeral = hexToBytes(handOver.ephemeral);
        const nonce = hexToBytes(handOver.nonce);
        if (ephemeral.length !== 32 || nonce.length !== NONCE_BYTES)
            return null;
        const memberX = x25519.fromEd25519Public(identity.publicKey);
        const key = sealingKey(x25519.getSharedSecret(x25519.fromEd25519Secret(identity.secretKey), ephemeral), ephemeral, memberX, handOver.cohort, member);
        const seed = tryOpen(key, nonce, fromBase64(handOver.sealed), boundTo(handOver.cohort, member));
        if (seed === null || seed.length !== SEED_BYTES)
            return null;
        if (bytesToHex(ed25519.getPublicKey(seed)) !== handOver.cohort)
            return null;
        return seed;
    }
    catch {
        return null;
    }
}
