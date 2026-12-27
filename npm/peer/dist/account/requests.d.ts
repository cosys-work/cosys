import { type InstallRow } from './installs.js';
/**
 * The acts a linked install may ask for. **A new pairing with a provider** is one since PLAN M54-6:
 * the linked app runs the ceremony with the provider's desk itself, under the account's key (which
 * it knows; the desk pairs with that), and asks for the pairing it confirmed: the provider's signed
 * listing, the desk, and the share she chose. The install holding the key checks the listing again
 * before it remembers the provider and writes the share. A pairing between two people stays the
 * account key's own ceremony, from the app that holds it.
 */
/**
 * **Her adoption of a release** is one since PLAN M62-3 (ADR-21 §7): turning a plugin on, or taking
 * its newer listing, on a linked install asks the account for the `adopt` row, which the install
 * holding the key writes and the sibling sync brings back.
 */
export declare const REQUESTED_ACTS: readonly ["grant", "revoke", "erasure_request", "pairing", "adopt"];
export type RequestedAct = (typeof REQUESTED_ACTS)[number];
export interface AccountRequest {
    /** A ULID, made where she asked. */
    readonly id: string;
    readonly act: RequestedAct;
    /**
     * What she asked for, as JSON text: a grant's payload, a revocation's payload, or an erasure's
     * `{ peer, scope }`. The install that holds the key builds the act from it, with the account key.
     */
    readonly payload: string;
    /** When she asked, on the asking install. */
    readonly at: string;
    /** The asking install's device id. */
    readonly deviceId: string;
    /** The asking install's key, lowercase hex, which signs the request. */
    readonly installKey: string;
    /** The account asked, lowercase hex: a request for one account never stands for another. */
    readonly accountKey: string;
    readonly signature: string;
}
export type RequestFields = Omit<AccountRequest, 'installKey' | 'signature'>;
/** A request, signed with the asking install's seed. */
export declare function signAccountRequest(installSeed: Uint8Array, fields: RequestFields): AccountRequest;
/** Whether `value` is a request for `accountKey`, well formed and signed by the install it names. Never throws. */
export declare function verifyAccountRequest(value: unknown, accountKey: string): value is AccountRequest;
/**
 * Why the install that holds the key does not sign what was asked.
 *
 * - `retired`: the asking install was retired from the account. Final.
 * - `not_listed`: the asking install is not on the account's list as this install holds it.
 * - `unreadable`: what it asked for does not make the act (a grant that does not parse, say). Decided
 *   where the act is built, from the payload alone, so it too is the same in any order.
 * - `not_granted`: the asking install is a **helper's** (ADR-34 S11f), and she did not name this act
 *   among those it may ask. Decided against her naming as it stands when the request arrives, and
 *   kept, so a request is still decided once.
 */
export type RequestRefusal = 'retired' | 'not_listed' | 'unreadable' | 'not_granted';
export type RequestDecision = {
    readonly kind: 'sign';
} | {
    readonly kind: 'refuse';
    readonly reason: RequestRefusal;
};
/**
 * What the install that holds the account key does with a verified request, given the account's
 * install rows as it holds them: sign it for any install on the list, refuse it from one retired.
 * A function of the request and the list alone (the receive rule), so the same request reads to
 * the same act in any order and however often it arrives; `forwarding` in the identity part keeps
 * each decision once, so an act is signed once.
 */
export declare function decideRequest(request: AccountRequest, installs: readonly InstallRow[], accountKey: string): RequestDecision;
/**
 * What the install that holds the key tells the asking install, once it has decided: the act it
 * signed (by the act row's id), or why it did not. It travels in a frame the account key sealed, so
 * it needs no signature of its own.
 */
export interface RequestAnswer {
    readonly request: string;
    readonly outcome: 'signed' | 'refused';
    /** The id of the act row the account key's install wrote, when signed. */
    readonly act: string | null;
    readonly reason: RequestRefusal | null;
}
/** Whether `value` reads as an answer. Never throws. */
export declare function isRequestAnswer(value: unknown): value is RequestAnswer;
