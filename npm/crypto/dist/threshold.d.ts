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
/** A keyholder's round-1 broadcast, as hex. Public. */
export interface DkgCommitment {
    readonly identifier: string;
    readonly commitment: readonly string[];
    readonly proofOfKnowledge: string;
}
/** A keyholder's state between rounds. Secret: it holds polynomial coefficients. */
export interface DkgState {
    readonly __dkgState: true;
}
/** One keyholder's result: the group key every keyholder agrees on, and its own share. */
export interface DkgResult {
    /** The group public key, 33-byte compressed point as hex. */
    readonly groupKey: string;
    /** Each keyholder's verifying share, by identifier, as hex. Public. */
    readonly verifyingShares: Readonly<Record<string, string>>;
    /** This keyholder's share. Secret until it is released. */
    readonly share: KeyShare;
}
export interface KeyShare {
    readonly identifier: string;
    readonly signingShare: string;
}
/** The DKG identifier for a keyholder's name: stable across attempts. */
export declare const dkgIdentifier: (name: string) => string;
/** Round 1: this keyholder's commitment (to broadcast) and its secret state (to keep). */
export declare function dkgRound1(name: string, k: number, n: number): {
    commitment: DkgCommitment;
    state: DkgState;
};
/**
 * Round 2: checks every other keyholder's proof of knowledge, and gives the share this keyholder
 * owes each of them, by identifier. Each share is secret: seal it to its recipient.
 */
export declare function dkgRound2(state: DkgState, others: readonly DkgCommitment[]): Record<string, string>;
/** Round 3: from the others' commitments and the shares they sent, this keyholder's result. */
export declare function dkgRound3(state: DkgState, others: readonly DkgCommitment[], received: Readonly<Record<string, string>>): DkgResult;
/**
 * Whether the round-2 share a dealer sent a recipient is the one its commitment fixes (Feldman's
 * check, RFC 9591 Appendix C.2 `vss_verify`): share·G equals the sum of the commitment's points
 * times the recipient's identifier to each power. Public: anyone can check a complaint with it once
 * the recipient reveals the share.
 */
export declare function dealtShareValid(dealer: DkgCommitment, recipient: string, share: string): boolean;
/** Whether a released share is the one its keyholder holds: its point is the verifying share. */
export declare function shareMatches(share: KeyShare, verifyingShares: Readonly<Record<string, string>>): boolean;
/**
 * The group secret from at least k shares, or `null` if they do not rebuild the group key. Shares
 * that do not match their verifying share are left out first, so one bad share cannot spoil k good.
 */
export declare function combineShares(shares: readonly KeyShare[], k: number, n: number, groupKey: string, verifyingShares: Readonly<Record<string, string>>): Uint8Array | null;
/** A fresh secp256k1 key pair for receiving sealed messages: hex secret and compressed public key. */
export declare function transportKeyPair(): {
    secret: string;
    publicKey: string;
};
/** The public key of a transport secret (hex), compressed, as `transportKeyPair` gives it. */
export declare function transportPublicKey(secret: string): string;
/** A message sealed to a secp256k1 public key: ephemeral key, nonce and ciphertext, as hex. */
export interface SealedBox {
    readonly epk: string;
    readonly nonce: string;
    readonly ct: string;
}
/**
 * Another implementation of the same secp256k1 ECDH: the shared point's 32-byte x coordinate for a
 * 32-byte secret and a 33-byte compressed point, or `null` to leave the step to noble. ECDH is
 * deterministic, so an implementation that answers gives noble's x; a Node caller passes OpenSSL's,
 * about six times faster. Not for Hermes, where noble is the only implementation.
 */
export type SharedX = (secret: Uint8Array, epk: Uint8Array) => Uint8Array | null;
/** Seals `plaintext` to `publicKey` (hex, compressed) under the domain tag `info`. */
export declare function sealTo(publicKey: string, plaintext: Uint8Array, info: string): SealedBox;
/**
 * Opens a box with the secret key (bytes or hex) it was sealed to, or `null` if it does not open.
 * `sharedX`, when given, computes the ECDH step; where it answers `null`, noble does.
 */
export declare function openWith(secret: Uint8Array | string, box: SealedBox, info: string, sharedX?: SharedX): Uint8Array | null;
