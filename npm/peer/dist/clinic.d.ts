import { type GrantPayload } from './deps.js';
import { type OperatorEntry } from './operator-directory.js';
/**
 * The patient's half of a clinic share (ADR-17 §1, ADR-20 §3).
 *
 * A clinic is a peer: it pairs the way a daughter does (ADR-18 §4), is sent rows under a grant
 * the way a daughter is, and is asked to erase the way a daughter is. What differs is the
 * share. A clinic reads values, so a clinic grant is the `full` view and never a band; the
 * patient still names the period, the kinds and whether photographs go.
 *
 * **The other end is the clinic app now** (PLAN M13-C3, 2026-10-02). This file used to hold
 * `createClinicCounterpart`, the reference the clinic was to be built against, with
 * `clinic.test.ts` driving it end to end. The clinic node is `apps/clinic/src/node/clinic-node.ts`,
 * the reference is retired, and the same end-to-end cases run there against SQLite. What stays
 * here is the one thing TApp needs to make a clinic share: the grant.
 *
 * **Reachable from one route.** `scripts/check-peer-fence.mjs` §6 asserts that TApp names
 * `clinicGrant` only in `apps/tapp/src/app/pairing/clinic.tsx`, which verifies the clinic's
 * operator-signed directory entry before it shows a confirmation and asks `shareActsOpen()` like
 * every other share act (ADR-20 §3).
 */
/** What a patient chooses when sharing with a clinic. The view is not a choice (above). */
export interface ClinicShare {
    /** Kinds a grant can scope by (`isGrantScopeKind`); the patient's own, for the health modality. */
    readonly kinds?: readonly string[];
    /** The start of the shared period, ISO 8601; absent leaves the start open. */
    readonly from?: string;
    /** The end of the shared period, ISO 8601; absent leaves the end open. */
    readonly to?: string;
    /** Whether attachment bytes (photographs, reports) travel with their rows. */
    readonly attachments: boolean;
}
/**
 * The version of the consent text a patient reads before pairing with a clinic (ADR-20 §3, §9;
 * PLAN M13-D2). TApp shows the text; both sides record this, so the clinic's pairing record says
 * which words the patient agreed to, and a change to the words is a new version.
 */
export declare const CLINIC_CONSENT_VERSION = "clinic-consent/4";
/** The grant a clinic share resolves to, stored like any other grant (ADR-16 §3). */
export declare function clinicGrant(clinicKey: string, share: ClinicShare): GrantPayload;
/**
 * A clinic, as the operator lists it. A person is identified by the code two people read aloud; a
 * clinic is identified by a list, because without one anyone with a laptop could present
 * themselves as a clinic (ADR-20 §3). So the operator signs an entry for each clinic and the app ships
 * the operator's public key: a patient's phone verifies the signature and the dates, offline, before it
 * shows a clinic to pair with, and shows the name and registration from the entry rather than
 * anything the desk typed.
 *
 * The entry also carries what only the operator may set (ADR-20 §11): the tier and its active-patient
 * limit, so a clinic cannot grant itself one, and the archive's backup window, which the
 * consent screen states. A tier change is a new signed entry, not a build.
 */
interface ClinicEntryCommon {
    /** The clinic's Ed25519 key, lowercase hex: what its signed rows verify against. */
    readonly clinicKey: string;
    /** The clinic's name as it is registered. */
    readonly name: string;
    /** The registration a patient can check: the DoHS facility registration, as the operator recorded it. */
    readonly registration: string;
    /** The tier, and its active-patient limit; `null` is no limit. */
    readonly tier: {
        readonly name: string;
        readonly activeLimit: number | null;
    };
    /** The clinic archive's backup window, in days (ADR-17 §5). */
    readonly backupWindowDays: number;
    /** ISO 8601. The entry is not believed before this or after `expiresAt`. */
    readonly issuedAt: string;
    /**
     * ISO 8601. When the entry stops being believed: after `issuedAt`, and at most
     * `CLINIC_ENTRY_MAX_DAYS` from it.
     */
    readonly expiresAt: string;
}
/**
 * The provider types the directory operator verifies (ADR-29 §2's packs; ADR-20 §3 as amended 2026-11-04), and
 * the council whose number the operator checked for each before signing (PLAN M43-0): the Nepal
 * Medical Council for a clinic or hospital, the Nepal Pharmacy Council for a pharmacy, the Nepal
 * Health Professional Council for a lab, therapy or diet provider; none for a gym or a service
 * provider, whose people sign as themselves (ADR-29 §7, AGENTS.md rule 11 as widened 2026-11-05).
 */
export declare const PROVIDER_TYPES: readonly ["clinic", "hospital", "pharmacy", "lab", "therapy", "diet", "gym", "service"];
export type ProviderType = (typeof PROVIDER_TYPES)[number];
export declare const COUNCILS: readonly ["nmc", "npc", "nhpc", "nnc", "namc"];
export type CouncilCode = (typeof COUNCILS)[number];
export declare const COUNCIL_FOR: Readonly<Record<ProviderType, CouncilCode | null>>;
/** What the operator may record as checked; `council:<code>` names the council whose number it saw. */
export declare const ENTRY_CHECKS: readonly ["registration", "hfr", "licence", ...("council:nmc" | "council:npc" | "council:nhpc" | "council:nnc" | "council:namc")[]];
export type EntryCheck = (typeof ENTRY_CHECKS)[number];
/** The first format: still believed, so a clinic listed before PLAN M43 keeps working. */
export interface ClinicDirectoryEntryV1 extends ClinicEntryCommon {
    readonly version: 1;
}
/**
 * The second format (PLAN M43-0): the first's fields, then what the directory operator verified at install.
 * The council numbers themselves stay in the operator's ledger, never in the signed entry.
 */
export interface ClinicDirectoryEntryV2 extends ClinicEntryCommon {
    readonly version: 2;
    readonly providerType: ProviderType;
    /** The Health Facility Registry code, where the provider is in it. */
    readonly hfrCode: string | null;
    /** The operating licence: who issued it and its number. */
    readonly licence: {
        readonly authority: string;
        readonly number: string;
    };
    /** The checks that passed, in `ENTRY_CHECKS` order. */
    readonly checks: readonly EntryCheck[];
}
/**
 * A clinic, as the operator lists it. A person is identified by the code two people read aloud; a
 * clinic is identified by a list, because without one anyone with a laptop could present
 * themselves as a clinic (ADR-20 §3). So the operator signs an entry for each clinic and the app ships
 * the operator's public key: a patient's phone verifies the signature and the dates, offline, before it
 * shows a clinic to pair with, and shows the name and registration from the entry rather than
 * anything the desk typed.
 *
 * The entry also carries what only the operator may set (ADR-20 §11): the tier and its active-patient
 * limit, so a clinic cannot grant itself one, and the archive's backup window, which the
 * consent screen states. A tier change is a new signed entry, not a build.
 */
export type ClinicDirectoryEntry = ClinicDirectoryEntryV1 | ClinicDirectoryEntryV2 | ClinicDirectoryEntryV3;
/**
 * The third format (ADR-28 §3 as amended 2026-11-06; PLAN M31-7): the second's fields, then the
 * rails the payee accepts a request to pay on, by their configured labels, never a rail's name
 * (R8). A payer's app offers only these, and checks the request's payee against this entry; a
 * change of rails is a new signed entry. Empty when the payee takes no request to pay. A SOMA
 * business is listed in the same directory, as `service`, with its payee key as `clinicKey`.
 */
export interface ClinicDirectoryEntryV3 extends Omit<ClinicDirectoryEntryV2, 'version'> {
    readonly version: 3;
    readonly rails: readonly string[];
    /**
     * The relays the provider's desk app runs at its sites (ADR-38 §4; PLAN M58-2): site operator
     * entries, signed with this listing, so a phone trusts a site's relay by the signature that
     * lists the clinic. Absent on a listing without one, whose bytes are then what they were; a
     * phone reads them with `siteEntriesOf` once the listing verifies.
     */
    readonly sites?: readonly OperatorEntry[];
}
/** The rails a listed payee accepts a request to pay on: none before the third format. */
export declare function payRailsOf(entry: ClinicDirectoryEntry): readonly string[];
/** Whether a v2 entry's checks name the council its provider type is checked against. */
export declare function councilChecked(entry: ClinicDirectoryEntryV2 | ClinicDirectoryEntryV3): boolean;
/** A clinic's directory entry with the operator's signature over it. */
export interface SignedClinicEntry {
    /** The entry the signature covers. */
    readonly entry: ClinicDirectoryEntry;
    /** The operator's directory key, lowercase hex. Must be one the app ships. */
    readonly signer: string;
    /** Ed25519 over `clinicEntryBytes(entry)`, lowercase hex. */
    readonly signature: string;
}
/** How long an entry may be valid, at most; a longer one is refused whoever signed it. */
export declare const CLINIC_ENTRY_MAX_DAYS = 400;
/**
 * The bytes the operator signs: every field, in a fixed order, as one JSON array after a context line.
 * `packages/peer/server/clinic-directory-cli.mjs` builds the same bytes in Node; the vectors in
 * `clinic-directory-vectors.json` hold both to it.
 */
export declare function clinicEntryBytes(entry: ClinicDirectoryEntry): Uint8Array;
/** Why a signed entry is not believed, or `null` when it is. */
export type ClinicEntryProblem = 'shape' | 'signer' | 'signature' | 'not_yet' | 'expired' | 'too_long';
/**
 * Checks a signed entry against the directory keys the app trusts and the clock, offline. The
 * pairing route shows nothing about a clinic until this says `null`.
 */
export declare function clinicEntryProblem(signed: SignedClinicEntry, trustedSigners: readonly string[], now?: number): ClinicEntryProblem | null;
/**
 * The string the clinic's desk shows as a QR and a long code (PLAN M13-D3): the signed entry,
 * so a phone can verify the clinic with no network. The entry's key is the clinic's identity,
 * the one every device of the clinic holds (ADR-20 §3). One line, URL-shaped, like a person's
 * invite.
 */
export declare const CLINIC_INVITE_PREFIX = "tapp://clinic/1/";
/**
 * Where the desk that shows the code is on the clinic's network (ADR-35 §1 as amended 2026-11-13;
 * PLAN M51-9): its own endpoint and its addresses, carried **inside** the pairing code after the
 * signed entry as `?desk=<endpoint id>/<ip:port>,<ip:port>`. It is not signed and nothing in it is
 * believed: the session's handshake proves the clinic, so a wrong endpoint fails to connect and the
 * phone falls back to the relay. Base64url has no `?`, so the entry before it reads as it always did.
 */
export interface ClinicInviteDesk {
    /** The desk's own endpoint id, lowercase hex. */
    readonly endpointId: string;
    /** Where it is bound on the clinic's network, `ip:port` or `[ipv6]:port`. */
    readonly addresses: readonly string[];
}
/**
 * The desk's half of the sealed clinic route (ADR-18 §4.6; PLAN M59-4): a commitment to the nonce
 * the desk holds for this one patient, and the one-time secret that admits her phone's session, as
 * an invite with a session carries them. Carried as `pair=<commitment>.<secret>` after the desk's
 * part, unsigned like it: the commitment is what makes the six digits safe to compare, and the
 * secret only stops another phone opening a session first. A fresh pair for each patient.
 */
export interface ClinicInvitePairing {
    /** `pair-commit/v2` over the clinic key and the desk's nonce, 16 bytes as lowercase hex. */
    readonly commitment: string;
    /** The one-time secret, 16 bytes as lowercase hex. */
    readonly secret: string;
}
/** A clinic invite as decoded from the desk's QR or long code: see `CLINIC_INVITE_PREFIX`. */
export interface ClinicInvite {
    /** The clinic's operator-signed entry, not yet checked. */
    readonly signed: SignedClinicEntry;
    /** The desk showing it, when it knows its addresses; dropped when it does not read. */
    readonly desk?: ClinicInviteDesk;
    /** The desk's commitment and secret (M59-4); an invite without it cannot be paired from. */
    readonly pairing?: ClinicInvitePairing;
}
/**
 * Encodes an invite as `CLINIC_INVITE_PREFIX` followed by unpadded base64url JSON: the signer, the
 * signature and the entry's fields as one array in a fixed order.
 */
export declare function encodeClinicInvite(invite: ClinicInvite): string;
/**
 * The invite in a scanned or typed text, or null for anything else. Whitespace is ignored and the
 * prefix is matched without regard to case. Its entry is not yet believed: `clinicEntryProblem`
 * decides that.
 */
export declare function decodeClinicInvite(input: string): ClinicInvite | null;
export {};
