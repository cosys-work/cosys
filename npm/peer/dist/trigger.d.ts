/**
 * QR triggers (ADR-21 §7; PLAN M22-5): a signed request to open one thing, shown as a QR or a
 * link, `tapp://trigger/1/…`, by either app.
 *
 * **A trigger opens; it never acts.** It names what to open, a form, a plugin, or a patient's
 * record at a clinic's desk, and who signed it, and the app that reads it shows who asks for what
 * before anything happens, as an invite does. Opening a form shows the form; turning on a plugin
 * is still the patient's switch; opening a record still asks the role the desk's person holds. So
 * a trigger does nothing a tap could not.
 *
 * **This module checks the signature and the dates, and nothing about the signer.** Whether the
 * key that signed may ask for this is each app's: on a phone, the operator's directory key, a
 * clinic it paired with, or the provider whose believed listing it is (founder, 2026-10-24: "listed
 * providers and paired clinics"); at a clinic's desk, a patient it holds a share from. A trigger
 * names no host and carries no record, so a photograph of one tells its reader only what it asks.
 *
 * The bytes are a context line and the fields in a fixed order; the code is that array plus the
 * signature, base64url, short enough for a QR a phone reads at arm's length.
 */
export declare const TRIGGER_PREFIX = "tapp://trigger/1/";
/** What a trigger may open. */
export declare const TRIGGER_OPENS: readonly ["form", "plugin", "record"];
export type TriggerOpen = (typeof TRIGGER_OPENS)[number];
/** How long a trigger may be valid, at most: a poster at a desk stays up for a while. */
export declare const TRIGGER_MAX_DAYS = 400;
export interface Trigger {
    readonly version: 1;
    /** The key that signed it, hex: a listing's provider, a clinic, the operator or a patient. */
    readonly signer: string;
    readonly open: TriggerOpen;
    /** The form's or plugin's id; empty for a record, which the signer's key names. */
    readonly id: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
}
export interface SignedTrigger extends Trigger {
    /** Ed25519 over `triggerBytes`, hex. */
    readonly signature: string;
}
/** The bytes a trigger's signature covers. */
export declare function triggerBytes(trigger: Trigger): Uint8Array;
/** A trigger signed with `secretKey`, whose public half becomes its `signer`. */
export declare function signTrigger(request: {
    readonly open: TriggerOpen;
    readonly id: string;
    readonly issuedAt: string;
    readonly expiresAt: string;
}, secretKey: Uint8Array): SignedTrigger;
/** Why a trigger is not read, or `null` when its signature and dates hold. */
export type TriggerProblem = 'shape' | 'signature' | 'not_yet' | 'expired' | 'too_long';
export declare function triggerProblem(trigger: SignedTrigger, now?: number): TriggerProblem | null;
/** A trigger as the QR or link shows it. */
export declare function encodeTrigger(trigger: SignedTrigger): string;
/** The trigger in a scanned, tapped or typed text, or `null`; not yet checked (`triggerProblem`). */
export declare function decodeTrigger(input: string): SignedTrigger | null;
