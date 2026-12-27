import { createPairingNonce, type ConfirmationCode } from '../pairing.js';
import type { InstallRow } from './installs.js';
/**
 * **Linking a second app to her account** (ADR-34 §4 as amended 2026-11-08; PLAN M48-2), on one
 * phone, with nothing leaving it. The first app holds the account key; the second has made an
 * install key of its own, which never becomes the account's secret (founder, Q1).
 *
 * The same three steps as two people pairing (ADR-18 §4, `pairing.ts`), so a copied code is no
 * use to whoever copies it:
 *
 * 1. **The offer**, shown by the first app: the account key and a commitment to a nonce.
 * 2. **The answer**, from the second app: its install key, its device id and a nonce of its own.
 * 3. **The reveal**, from the first app: its nonce. Both apps now show the same four pictures and
 *    six digits, from both keys and both nonces, and she says they match on both. Only then does
 *    the first app sign the install's join row (`signInstallRow`), which the reveal's sequel, the
 *    **grant**, carries to the second app.
 *
 * Every message is a `tapp://link/1/` string, and every hash is under a link context, so no link
 * message or code can pass for a pairing's, or the other way.
 */
export declare const LINK_URI_PREFIX = "tapp://link/1/";
export type LinkMessage = {
    readonly step: 'offer';
    readonly account: string;
    readonly commitment: string;
} | {
    readonly step: 'answer';
    readonly account: string;
    readonly install: string;
    readonly deviceId: string;
    readonly nonce: string;
} | {
    readonly step: 'reveal';
    readonly account: string;
    readonly install: string;
    readonly nonce: string;
} | {
    readonly step: 'grant';
    readonly join: InstallRow;
};
/** A fresh link nonce, as hex. One per link, never reused. */
export declare const createLinkNonce: typeof createPairingNonce;
/** What the offer carries: a commitment to the first app's nonce, bound to the account key. */
export declare function linkCommitment(account: string, nonce: string): string;
/** Whether a revealed nonce opens the offer's commitment: the second app's check. */
export declare function opensLinkCommitment(account: string, commitment: string, nonce: string): boolean;
/** The code both apps show, from the account key, the install key and both nonces, by role. */
export declare function linkConfirmation(input: {
    readonly account: string;
    readonly install: string;
    readonly accountNonce: string;
    readonly installNonce: string;
}): ConfirmationCode;
/** A link message as the string one app shows and the other reads. */
export declare function encodeLinkMessage(message: LinkMessage): string;
/** A link message read back, or null. What it says is checked by the step that reads it. */
export declare function decodeLinkMessage(text: string): LinkMessage | null;
