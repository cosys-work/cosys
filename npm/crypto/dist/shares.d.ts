import './entropy.js';
/**
 * Shamir's secret sharing over GF(2^8), for guardian recovery (ADR-03 S11a, decided 2026-11-28).
 *
 * The library is `shamir-secret-sharing` 0.0.4, pinned exactly (ADR-01 §7, added 2026-11-29).
 * It was audited by Cure53 and by Zellic in 2023. Version 0.0.4 draws every coefficient uniformly,
 * the zero byte included, which is the construction whose any `threshold - 1` shares say nothing
 * about the secret; the ADR says what changed since the audits and why we take it.
 *
 * This module is the only place that imports it (ESLint `SHARES_OUTSIDE_CRYPTO`), and it narrows
 * the library's ranges to the ones recovery uses: a secret of 16 to 64 bytes, two to ten shares,
 * and a threshold of at least two, so no single share is ever enough.
 *
 * The library does not check what it reconstructs (its README says so): wrong or mixed shares
 * combine to wrong bytes without an error. Every caller therefore uses the result as an AEAD
 * key, whose tag is the check.
 *
 * @module
 */
export declare const MIN_SHARES = 2;
export declare const MAX_SHARES = 10;
export declare const MIN_THRESHOLD = 2;
export declare class ShareError extends Error {
    constructor(message: string);
}
/** Splits `secret` into `count` shares, any `threshold` of which rebuild it. */
export declare function splitSecret(secret: Uint8Array, count: number, threshold: number): Promise<Uint8Array[]>;
/**
 * Rebuilds a secret from shares. Throws on fewer than two, on shares of different lengths and on
 * two shares with the same index. Shares below the threshold, or from different splits, rebuild
 * wrong bytes, which the caller's AEAD refuses.
 */
export declare function combineShares(shares: readonly Uint8Array[]): Promise<Uint8Array>;
