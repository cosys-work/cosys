import { type Assertion, type AssertionInput, type BridgeKind, type Protocol } from './deps.js';
/**
 * A bridge, as the operator lists it (ADR-22 §4, §6; PLAN M19-3). A bridge is paired like a clinic:
 * against an entry the operator's directory key signs, which the patient's phone verifies offline
 * before it shows the bridge, and which names what the bridge may write. Whoever runs it, the
 * operator on its estate or a clinic on its own node (ADR-22 call 4, 2026-10-22), the operator
 * signs the entry, so a clinic's bridge is no more trusted than the clinic, and the entry says
 * which of the two holds what it imports.
 *
 * The entry is read as an assertion too (`bridgeOfAssertion`): the operator says `bridge_of`
 * about the bridge key, as the clinic entry is `licensed_clinic` (ADR-23 §5). It carries no
 * number but its dates and a backup window, and nothing ranks one bridge above another.
 */
export interface BridgeDirectoryEntry {
    /** The entry format; only `1` exists. */
    readonly version: 1;
    /** The bridge's Ed25519 key, lowercase hex: what its rows verify against. */
    readonly bridgeKey: string;
    /** What the patient sees it called, as the operator recorded it. */
    readonly name: string;
    /** Who runs it: the operator's name, or the clinic's registered name. */
    readonly operator: string;
    /** The clinic that runs it, by its key, or `null` when the operator does (ADR-22 call 4). */
    readonly clinicKey: string | null;
    /** The protocols it reads (`@cosys/record`'s list). */
    readonly protocols: readonly Protocol[];
    /** The kinds it may write; a row of any other kind is refused on the phone. */
    readonly kinds: readonly EntryKind[];
    /** The bridge's tier, by name (1 to 40 characters). */
    readonly tier: {
        readonly name: string;
    };
    /** How long the bridge's backups keep what it imported, in days (ADR-17 §5). */
    readonly backupWindowDays: number;
    /** When the operator signed the entry, an ISO 8601 timestamp. */
    readonly issuedAt: string;
    /**
     * When the entry stops verifying, an ISO 8601 timestamp after `issuedAt` and at most
     * `BRIDGE_ENTRY_MAX_DAYS` from it.
     */
    readonly expiresAt: string;
    /**
     * The Nostr relays this bridge may reach, as `wss://` addresses (founder, 2026-10-24; ADR-22 §5
     * as amended): the operator's own and any public ones, signed here so the bridge's egress is a
     * list the operator signed. Absent on a bridge that speaks to no relay.
     */
    readonly relays?: readonly string[];
}
/** A relay address a bridge entry may name: `wss://`, a lowercase host, an optional port and path. */
export declare const RELAY_URL: RegExp;
/** The most relays one entry names. */
export declare const RELAYS_MAX = 8;
/** A bridge's directory entry with the operator's signature over it. */
export interface SignedBridgeEntry {
    /** The entry the signature covers. */
    readonly entry: BridgeDirectoryEntry;
    /** The operator's directory key, lowercase hex. Must be one the app ships. */
    readonly signer: string;
    /** Ed25519 over `bridgeEntryBytes(entry)`, lowercase hex. */
    readonly signature: string;
}
/** The longest a bridge entry may be valid, from `issuedAt` to `expiresAt`, in days. */
export declare const BRIDGE_ENTRY_MAX_DAYS = 400;
/**
 * The bytes the operator signs: every field in a fixed order, as one JSON array after a context
 * line. `packages/peer/server/bridge-directory.mjs` builds the same bytes in Node; the vectors in
 * `bridge-directory-vectors.json` hold both to it.
 */
export declare function bridgeEntryBytes(entry: BridgeDirectoryEntry): Uint8Array;
/**
 * Why `bridgeEntryProblem` refused an entry: a malformed entry, a signer the app does not trust, a
 * signature that does not verify, an entry not yet issued or already expired (with a day's grace
 * either side), or a validity longer than `BRIDGE_ENTRY_MAX_DAYS`.
 */
/**
 * The kinds a bridge's entry may list: a bridge's own, and `pay:status` for a request-to-pay
 * bridge, which a phone takes only from a bridge whose operator-signed entry lists it (ADR-28
 * call 18, 2026-11-05).
 */
export declare const ENTRY_KINDS: readonly (BridgeKind | 'pay:status')[];
/** One of `ENTRY_KINDS`. */
export type EntryKind = BridgeKind | 'pay:status';
export type BridgeEntryProblem = 'shape' | 'signer' | 'signature' | 'not_yet' | 'expired' | 'too_long';
/** Checks a signed entry against the directory keys the app trusts and the clock, offline. */
export declare function bridgeEntryProblem(signed: SignedBridgeEntry, trustedSigners: readonly string[], now?: number): BridgeEntryProblem | null;
/**
 * What `verifyBridgeRow` takes: each bridge the patient paired with, by key, and the kinds its
 * entry permits. An entry that no longer verifies (expired, a signer the app stopped trusting)
 * drops out, so its bridge's next row is refused as unpaired.
 */
export declare function pairedBridges(entries: readonly SignedBridgeEntry[], trustedSigners: readonly string[], now?: number): ReadonlyMap<string, ReadonlySet<string>>;
/**
 * The entry read as an assertion (ADR-23 §5): the operator's directory key says `bridge_of` about
 * the bridge key, between the entry's dates, naming the clinic that runs it when one does. A
 * reading of the entry the phone holds, not a second copy; `bridgeEntryProblem` decides whether it
 * is believed.
 */
export declare function bridgeOfAssertion(signed: SignedBridgeEntry): {
    readonly assertion: Assertion;
    readonly signer: string;
};
/** A one-time pairing code is 32 hex characters: sixteen random bytes, too many to guess. */
export declare const PAIRING_CODE: RegExp;
/**
 * What a one-time pairing code is kept as, by the bridge and in the patient's assertion: a digest
 * bound to the bridge key, so a code offered to one bridge pairs nothing at another, and the code
 * itself never leaves the patient's phone or the foreign side that printed it.
 */
export declare function pairingCodeDigest(bridgeKey: string, code: string): string;
/**
 * The assertion a patient's phone signs to pair with a bridge as one foreign subject: `paired_with`
 * about the bridge key, the subject as an `origin` (`fhir:Patient/…`, `csv:<lab>/<number>`), and
 * the code's digest as its evidence. The bridge believes it only when that digest was offered for
 * that subject (`@cosys/bridge`'s `pairing.ts`). A lab number alone is printed on paper and
 * guessable, so it is never enough.
 */
export declare function bridgePairingAssertion(options: {
    readonly bridgeKey: string;
    readonly subject: string;
    readonly code: string;
    readonly validFrom: string;
}): AssertionInput;
/**
 * What a lab prints on a report for the patient to scan (PLAN M19-3): the operator-signed entry
 * of the bridge that will carry the results, the patient's subject at that lab, and the one-time
 * code. The phone checks the entry against the directory keys it ships (`bridgeEntryProblem`)
 * before it shows the bridge, as it does a clinic's invite; the code goes to the provisioning
 * service once, to open the intake, and to nobody else.
 */
export declare const BRIDGE_INVITE_PREFIX = "tapp://bridge/1/";
/** A bridge invite as decoded from a printed report: see `BRIDGE_INVITE_PREFIX`. */
export interface BridgeInvite {
    /** The operator-signed entry of the bridge, not yet checked. */
    readonly signed: SignedBridgeEntry;
    /** The patient's subject at the lab, as an origin such as `csv:<lab>/<number>`. */
    readonly subject: string;
    /** The one-time pairing code, 32 lowercase hex characters (`PAIRING_CODE`). */
    readonly code: string;
}
/**
 * Encodes an invite as `BRIDGE_INVITE_PREFIX` followed by unpadded base64url JSON. Throws when the
 * code is not a valid pairing code.
 */
export declare function encodeBridgeInvite(invite: BridgeInvite): string;
/** The invite in a scanned text, or null for anything else. Its entry is not yet believed. */
export declare function decodeBridgeInvite(input: string): BridgeInvite | null;
