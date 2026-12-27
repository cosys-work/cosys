import type { SyncEntry } from './messages.js';
/**
 * **An operator's invitation, and its vetting, as the public posts app reads them** (ADR-25 §3;
 * the SOMA handoff, WP-3). Two uses motivate it in this package: the operator's tool writes an
 * invitation (`packages/bridge-nostr`'s `makeInvitation`, which imports the prefix and the shape
 * from here) and SOMA reads one; the operator signs `vetted_by` (`vetInvitee`) and SOMA checks it.
 * Neither names a host or a health kind.
 *
 * @module
 */
/** How an invitation is written for the app to read. */
export declare const INVITATION_PREFIX = "cosys-invite/1/";
/** An operator's invitation: whose `vetted_by` the invitee will get, the code, and until when. */
export interface Invitation {
    /** The operator's directory key, lowercase hex. */
    readonly operator: string;
    /** The code the provisioning service spends once per person, 32 hex characters. */
    readonly code: string;
    /** ISO 8601. */
    readonly until: string;
}
/** An invitation read back, or null when the text is not one or has expired. */
export declare function readInvitation(text: string, now?: number): Invitation | null;
/** What a believed `vetted_by` says: who vetted the unit, and whether it granted redistribution. */
export interface Vetting {
    /** The operator's directory key that signed it. */
    readonly operator: string;
    /** Whether the profile granted a paired clinic leave to carry its public posts (ADR-20 §16). */
    readonly redistribution: boolean;
}
/**
 * Whether `row` is a `vetted_by` about `unit`, signed by one of `operators` and within its window;
 * the vetting when it is, `null` otherwise. The receiver decides which operators it believes.
 */
export declare function vettingOf(row: Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>, unit: string, operators: readonly string[], now?: number): Vetting | null;
