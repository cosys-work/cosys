import { type PayQuote, type PayRequest, type PayRequestDraft, type Purpose } from './deps.js';
/**
 * A business taking payment by request (ADR-28 §3, calls 6, 19 and 21): the one set of rules for
 * its quote and its co-signature, wherever it works from. The founder's calls of 2026-11-06: a
 * business co-signs from its own SOMA persona, and businesses will also have desk apps of their
 * own. Both read and write the same `quote` (`payQuoteSchema`), the same texts
 * (`@cosys/record/pay-text`), and co-sign by these rules, so a customer's request reads the same to
 * a persona and to a desk.
 *
 * SOMA's kernel (`pay.rs`) implements the same rules in Rust; `pay-business-vectors-v1.json`, which
 * this module writes, holds both to one request and one co-signature.
 *
 * - **The business's key** is its payee key: what a request names as `payee.org` and what co-signs
 *   it. A SOMA persona's is its pay identity (`payIdentitySecret`); a desk app keeps its own.
 * - **A request from a quote** is `social` and `cosys`, for a payer she paired with, signed by her
 *   pay identity and her key for the relationship (call 16).
 * - **A co-signature** is given only to a request that names this business, that it did not start
 *   (call 6), whose actor signed it, that is not co-signed yet, that matches one of its quotes, and
 *   that has not run out. Every signature of hers stays, and it names who co-signed (ADR-28 §3 item
 *   5): a persona, as `business` under its listed name; a desk app, the person at the desk.
 *
 * @module
 */
/** SOMA's pay salt: a persona's relationship keys and its pay identity are both under it. */
export declare const SOMA_PAY_SALT = "cosys-public/pay/v1";
/** A SOMA persona's pay identity: the actor of its requests and the payee of its quotes. */
export declare function payIdentitySecret(seed: Uint8Array, salt?: string): Uint8Array;
/** The public key for a secret, lowercase hex. */
export declare const payKeyOf: (secret: Uint8Array) => string;
/** Her request from a business's quote, signed by her pay identity and her relationship key. */
export declare function requestFromQuote(input: {
    readonly quote: PayQuote;
    readonly actorSecret: Uint8Array;
    readonly relationshipSecret: Uint8Array;
    readonly payerKey: string;
    readonly purpose: Purpose;
    readonly requestId: string;
    readonly deviceId: string;
    readonly createdAt: string;
    readonly expiresAt: string;
}): PayRequestDraft;
/** Why a business would not co-sign a request. */
export type CosignProblem = 'unreadable' | 'not_ours' | 'own_request' | 'unsigned' | 'cosigned' | 'no_quote' | 'expired';
/** Every reason this business would not co-sign the request; empty when it would. */
export declare function cosignProblems(request: unknown, business: {
    readonly payee: string;
    readonly quotes: readonly PayQuote[];
    readonly now: Date;
}): CosignProblem[];
/** The business's co-signature, every signature of hers kept; or why not. */
export declare function cosignAsBusiness(request: unknown, business: {
    readonly secret: Uint8Array;
    /** The name it is listed under: the co-signing person a business names is itself (item 5). */
    readonly name: string;
    readonly quotes: readonly PayQuote[];
    readonly now: Date;
}): {
    readonly request: PayRequest;
} | {
    readonly refused: readonly CosignProblem[];
};
