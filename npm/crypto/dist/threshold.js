/**
 * Threshold keys over secp256k1, for vt's keyholders (ADR-03 amendment of 2026-12-11; vt plan track 4).
 *
 * Two things, both from the pinned `@noble/curves` and `@noble/ciphers` and no new package:
 *
 * - **A dealerless distributed key generation**: noble's FROST DKG (`secp256k1_FROST.DKG`, the
 *   Pedersen/Feldman rounds that frost-rs and noble's own tests target; RFC 9591 leaves DKG itself
 *   out of scope). n keyholders each publish a commitment, send every other keyholder one share,
 *   and end with the same group public key and a share of its secret each. Any k shares rebuild
 *   the secret; `combineShares` refuses a result whose public key is not the group key. This is
 *   the scheme VoteTorrent's engine uses (`vote-engine/src/crypto/dkg.ts`), so the two can be
 *   compared law for law.
 * - **Sealing to a secp256k1 public key** (`sealTo`, `openWith`): an ephemeral key, ECDH, HKDF-
 *   SHA-256 under a caller's `info` (the domain tag), then XChaCha20-Poly1305. A vote is sealed to
 *   the group key and opened only once k shares are released; a round-2 share is sealed to the
 *   recipient keyholder's transport key.
 *
 * The DKG state between rounds holds polynomial coefficients: it is secret, kept by its keyholder
 * and never written to a record.
 *
 * @module
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { secp256k1, secp256k1_FROST } from '@noble/curves/secp256k1.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { randomBytes } from './random.js';
const FROST = secp256k1_FROST;
const states = new WeakMap();
/** Our entropy source, in the shape noble's FROST takes (ADR-03: never noble's own default). */
const rng = (n = 32) => new Uint8Array(randomBytes(n));
/** The DKG identifier for a keyholder's name: stable across attempts. */
export const dkgIdentifier = (name) => FROST.Identifier.derive(name);
function checkThreshold(k, n) {
    if (!Number.isInteger(k) || !Number.isInteger(n) || k < 2 || k > n)
        throw new Error(`a threshold needs 2 <= k <= n (k ${k}, n ${n})`);
}
/** Round 1: this keyholder's commitment (to broadcast) and its secret state (to keep). */
export function dkgRound1(name, k, n) {
    checkThreshold(k, n);
    const r = FROST.DKG.round1(dkgIdentifier(name), { min: k, max: n }, undefined, rng);
    const state = { __dkgState: true };
    states.set(state, r.secret);
    return {
        state,
        commitment: {
            identifier: r.public.identifier,
            commitment: r.public.commitment.map((c) => bytesToHex(c)),
            proofOfKnowledge: bytesToHex(r.public.proofOfKnowledge),
        },
    };
}
const round1Of = (c) => ({
    identifier: c.identifier,
    commitment: c.commitment.map((x) => hexToBytes(x)),
    proofOfKnowledge: hexToBytes(c.proofOfKnowledge),
});
function secretOf(state) {
    const s = states.get(state);
    if (!s)
        throw new Error('not a DKG state from dkgRound1');
    return s;
}
/**
 * Round 2: checks every other keyholder's proof of knowledge, and gives the share this keyholder
 * owes each of them, by identifier. Each share is secret: seal it to its recipient.
 */
export function dkgRound2(state, others) {
    const out = FROST.DKG.round2(secretOf(state), others.map(round1Of));
    return Object.fromEntries(Object.entries(out).map(([id, p]) => [id, bytesToHex(p.signingShare)]));
}
/** Round 3: from the others' commitments and the shares they sent, this keyholder's result. */
export function dkgRound3(state, others, received) {
    const key = FROST.DKG.round3(secretOf(state), others.map(round1Of), Object.entries(received).map(([identifier, share]) => ({
        identifier,
        signingShare: hexToBytes(share),
    })));
    FROST.DKG.clean(secretOf(state));
    states.delete(state);
    const groupKey = key.public.commitments[0];
    if (!groupKey)
        throw new Error('DKG gave no group key');
    return {
        groupKey: bytesToHex(groupKey),
        verifyingShares: Object.fromEntries(Object.entries(key.public.verifyingShares).map(([id, v]) => [id, bytesToHex(v)])),
        share: { identifier: key.secret.identifier, signingShare: bytesToHex(key.secret.signingShare) },
    };
}
/**
 * Whether the round-2 share a dealer sent a recipient is the one its commitment fixes (Feldman's
 * check, RFC 9591 Appendix C.2 `vss_verify`): share·G equals the sum of the commitment's points
 * times the recipient's identifier to each power. Public: anyone can check a complaint with it once
 * the recipient reveals the share.
 */
export function dealtShareValid(dealer, recipient, share) {
    try {
        const Fn = secp256k1.Point.Fn;
        const x = Fn.fromBytes(hexToBytes(dkgIdentifier(recipient)));
        let power = Fn.ONE;
        let sum = secp256k1.Point.ZERO;
        for (const c of dealer.commitment) {
            sum = sum.add(secp256k1.Point.fromHex(c).multiply(power));
            power = Fn.mul(power, x);
        }
        const got = secp256k1.Point.BASE.multiply(Fn.fromBytes(hexToBytes(share)));
        return got.equals(sum);
    }
    catch {
        return false;
    }
}
/** Whether a released share is the one its keyholder holds: its point is the verifying share. */
export function shareMatches(share, verifyingShares) {
    const expected = verifyingShares[share.identifier];
    if (!expected)
        return false;
    try {
        const point = secp256k1.Point.BASE.multiply(secp256k1.Point.Fn.fromBytes(hexToBytes(share.signingShare)));
        return bytesToHex(point.toBytes(true)) === expected;
    }
    catch {
        return false;
    }
}
/**
 * The group secret from at least k shares, or `null` if they do not rebuild the group key. Shares
 * that do not match their verifying share are left out first, so one bad share cannot spoil k good.
 */
export function combineShares(shares, k, n, groupKey, verifyingShares) {
    checkThreshold(k, n);
    const good = shares.filter((s) => shareMatches(s, verifyingShares));
    const distinct = [...new Map(good.map((s) => [s.identifier, s])).values()];
    if (distinct.length < k)
        return null;
    const secret = FROST.combineSecret(distinct
        .slice(0, k)
        .map((s) => ({ identifier: s.identifier, signingShare: hexToBytes(s.signingShare) })), { min: k, max: n });
    return bytesToHex(secp256k1.getPublicKey(secret, true)) === groupKey ? secret : null;
}
/** A fresh secp256k1 key pair for receiving sealed messages: hex secret and compressed public key. */
export function transportKeyPair() {
    const secret = secp256k1.utils.randomSecretKey(randomBytes(48));
    return {
        secret: bytesToHex(secret),
        publicKey: bytesToHex(secp256k1.getPublicKey(secret, true)),
    };
}
/** The public key of a transport secret (hex), compressed, as `transportKeyPair` gives it. */
export function transportPublicKey(secret) {
    return bytesToHex(secp256k1.getPublicKey(hexToBytes(secret), true));
}
function boxKey(shared, epk, info) {
    return keyOfX(shared.slice(1), epk, info);
}
/** The box key from the shared point's x coordinate. */
function keyOfX(x, epk, info) {
    return hkdf(sha256, x, epk, new TextEncoder().encode(info), 32);
}
/** Seals `plaintext` to `publicKey` (hex, compressed) under the domain tag `info`. */
export function sealTo(publicKey, plaintext, info) {
    const e = secp256k1.utils.randomSecretKey(randomBytes(48));
    const epk = secp256k1.getPublicKey(e, true);
    const key = boxKey(secp256k1.getSharedSecret(e, hexToBytes(publicKey), true), epk, info);
    const nonce = randomBytes(24);
    const ct = xchacha20poly1305(key, nonce, new TextEncoder().encode(info)).encrypt(plaintext);
    return { epk: bytesToHex(epk), nonce: bytesToHex(nonce), ct: bytesToHex(ct) };
}
/**
 * Opens a box with the secret key (bytes or hex) it was sealed to, or `null` if it does not open.
 * `sharedX`, when given, computes the ECDH step; where it answers `null`, noble does.
 */
export function openWith(secret, box, info, sharedX) {
    try {
        const sk = typeof secret === 'string' ? hexToBytes(secret) : secret;
        const epk = hexToBytes(box.epk);
        const x = sharedX?.(sk, epk) ?? null;
        const key = x !== null && x.length === 32
            ? keyOfX(x, epk, info)
            : boxKey(secp256k1.getSharedSecret(sk, epk, true), epk, info);
        return xchacha20poly1305(key, hexToBytes(box.nonce), new TextEncoder().encode(info)).decrypt(hexToBytes(box.ct));
    }
    catch {
        return null;
    }
}
