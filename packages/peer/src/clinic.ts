import { ed25519, fromBase64, hexToBytes, toBase64, utf8, type GrantPayload } from './deps.ts';
import { environment } from './environment.ts';
import { siteEntryFields, siteEntryFromFields, siteEntryShapeOk, type OperatorEntry } from './operator-directory.ts';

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
// 2026-10-07 (ADR-20 §9, §15; PLAN M18-13): version 2 adds that the clinic may note the patient's
// year of birth and sex for its register, and that pages it prints or saves are its own copies.
// 2026-11-05 (ADR-20 §13 and §9 as amended; PLAN M36): version 3 says the clinic may note a date of
// birth rather than only the year, for the register and for the vaccines its schedule says are due.
// 2026-11-11 (ADR-33 §5 call 2; PLAN M42-2b): version 4 says the clinic may also note, for its
// register, the caste/ethnicity group she states and her address (district, local level, ward).
export const CLINIC_CONSENT_VERSION = 'clinic-consent/4';

/** The grant a clinic share resolves to, stored like any other grant (ADR-16 §3). */
export function clinicGrant(clinicKey: string, share: ClinicShare): GrantPayload {
  return {
    peer: clinicKey,
    view: 'full',
    ...(share.kinds === undefined ? {} : { kinds: [...share.kinds] }),
    ...(share.from === undefined ? {} : { from: share.from }),
    ...(share.to === undefined ? {} : { to: share.to }),
    attachments: share.attachments,
  };
}

// ── The clinic directory (ADR-20 §3, §11; PLAN M13-D1) ───────────────────────────────────────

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
  readonly tier: { readonly name: string; readonly activeLimit: number | null };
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
export const PROVIDER_TYPES = ['clinic', 'hospital', 'pharmacy', 'lab', 'therapy', 'diet', 'gym', 'service'] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];
export const COUNCILS = ['nmc', 'npc', 'nhpc', 'nnc', 'namc'] as const;
export type CouncilCode = (typeof COUNCILS)[number];
export const COUNCIL_FOR: Readonly<Record<ProviderType, CouncilCode | null>> = {
  clinic: 'nmc',
  hospital: 'nmc',
  pharmacy: 'npc',
  lab: 'nhpc',
  therapy: 'nhpc',
  diet: 'nhpc',
  gym: null,
  service: null,
};
/** What the operator may record as checked; `council:<code>` names the council whose number it saw. */
export const ENTRY_CHECKS: readonly ["registration", "hfr", "licence", ...("council:nmc" | "council:npc" | "council:nhpc" | "council:nnc" | "council:namc")[]] = ['registration', 'hfr', 'licence', ...COUNCILS.map((council) => `council:${council}` as const)] as const;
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
  readonly licence: { readonly authority: string; readonly number: string };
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
export function payRailsOf(entry: ClinicDirectoryEntry): readonly string[] {
  return entry.version === 3 ? entry.rails : [];
}

/** Whether a v2 entry's checks name the council its provider type is checked against. */
export function councilChecked(entry: ClinicDirectoryEntryV2 | ClinicDirectoryEntryV3): boolean {
  const council = COUNCIL_FOR[entry.providerType];
  return council === null || entry.checks.includes(`council:${council}`);
}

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
export const CLINIC_ENTRY_MAX_DAYS = 400;
const CLINIC_ENTRY_CONTEXT = 'tapp-clinic-directory/v1';
const HEX64 = /^[0-9a-f]{64}$/;

/**
 * The bytes the operator signs: every field, in a fixed order, as one JSON array after a context line.
 * `packages/peer/server/clinic-directory-cli.mjs` builds the same bytes in Node; the vectors in
 * `clinic-directory-vectors.json` hold both to it.
 */
export function clinicEntryBytes(entry: ClinicDirectoryEntry): Uint8Array {
  return utf8(`${CLINIC_ENTRY_CONTEXT}\n${JSON.stringify(entryFields(entry))}`);
}

/** The entry's fields in their fixed order: the first format's nine, the second's five, the third's rails. */
function entryFields(entry: ClinicDirectoryEntry): unknown[] {
  const common = [
    entry.version,
    entry.clinicKey,
    entry.name,
    entry.registration,
    entry.tier.name,
    entry.tier.activeLimit,
    entry.backupWindowDays,
    entry.issuedAt,
    entry.expiresAt,
  ];
  if (entry.version === 1) return common;
  const second = [...common, entry.providerType, entry.hfrCode, entry.licence.authority, entry.licence.number, entry.checks];
  if (entry.version === 2) return second;
  // The sites only when there are any (2026-11-27), so a listing without them is the bytes it was.
  return [...second, entry.rails, ...(entry.sites === undefined ? [] : [entry.sites.map(siteEntryFields)])];
}

/** Why a signed entry is not believed, or `null` when it is. */
export type ClinicEntryProblem =
  'shape' | 'signer' | 'signature' | 'not_yet' | 'expired' | 'too_long';

function entryShapeOk(entry: ClinicDirectoryEntry): boolean {
  const text = (value: unknown, max: number) =>
    typeof value === 'string' && value.trim() !== '' && value.length <= max;
  const common =
    (entry.version === 1 || entry.version === 2 || entry.version === 3) &&
    HEX64.test(entry.clinicKey) &&
    text(entry.name, 120) &&
    text(entry.registration, 60) &&
    text(entry.tier?.name, 40) &&
    (entry.tier.activeLimit === null ||
      (Number.isInteger(entry.tier.activeLimit) && entry.tier.activeLimit >= 0)) &&
    Number.isInteger(entry.backupWindowDays) &&
    entry.backupWindowDays >= 0 &&
    entry.backupWindowDays <= 365 &&
    !Number.isNaN(Date.parse(entry.issuedAt)) &&
    !Number.isNaN(Date.parse(entry.expiresAt));
  if (!common || entry.version === 1) return common;
  return (
    (PROVIDER_TYPES as readonly string[]).includes(entry.providerType) &&
    (entry.hfrCode === null || /^[0-9A-Za-z-]{1,20}$/.test(entry.hfrCode)) &&
    text(entry.licence?.authority, 60) &&
    text(entry.licence?.number, 60) &&
    Array.isArray(entry.checks) &&
    entry.checks.every((check) => (ENTRY_CHECKS as readonly string[]).includes(check)) &&
    entry.checks.join('|') === ENTRY_CHECKS.filter((check) => entry.checks.includes(check)).join('|') &&
    councilChecked(entry) &&
    (entry.version === 2 ||
      (Array.isArray(entry.rails) &&
        entry.rails.length <= 8 &&
        entry.rails.every((rail) => typeof rail === 'string' && /^[a-z0-9-]{2,32}$/.test(rail)) &&
        new Set(entry.rails).size === entry.rails.length &&
        (entry.sites === undefined || sitesOk(entry.sites))))
  );
}

/** A listing's sites: one to eight well-formed site entries with distinct ids (ADR-38 §4). */
function sitesOk(sites: unknown): boolean {
  return (
    Array.isArray(sites) &&
    sites.length > 0 &&
    sites.length <= 8 &&
    sites.every(siteEntryShapeOk) &&
    new Set(sites.map((site) => (site as OperatorEntry).id)).size === sites.length
  );
}

/**
 * Checks a signed entry against the directory keys the app trusts and the clock, offline. The
 * pairing route shows nothing about a clinic until this says `null`.
 */
export function clinicEntryProblem(
  signed: SignedClinicEntry,
  trustedSigners: readonly string[],
  now: number = environment().now(),
): ClinicEntryProblem | null {
  const { entry } = signed;
  if (typeof entry !== 'object' || entry === null || !entryShapeOk(entry)) return 'shape';
  if (!HEX64.test(signed.signer) || !trustedSigners.includes(signed.signer)) return 'signer';
  if (!/^[0-9a-f]{128}$/.test(signed.signature)) return 'signature';
  if (
    !ed25519.verify(
      hexToBytes(signed.signature),
      clinicEntryBytes(entry),
      hexToBytes(signed.signer),
    )
  ) {
    return 'signature';
  }
  const issued = Date.parse(entry.issuedAt);
  const expires = Date.parse(entry.expiresAt);
  if (expires - issued > CLINIC_ENTRY_MAX_DAYS * 86_400_000 || expires <= issued) return 'too_long';
  // A day's grace either side, for a phone whose clock is a little wrong.
  if (issued > now + 86_400_000) return 'not_yet';
  if (expires < now - 86_400_000) return 'expired';
  return null;
}

/**
 * The string the clinic's desk shows as a QR and a long code (PLAN M13-D3): the signed entry,
 * so a phone can verify the clinic with no network. The entry's key is the clinic's identity,
 * the one every device of the clinic holds (ADR-20 §3). One line, URL-shaped, like a person's
 * invite.
 */
export const CLINIC_INVITE_PREFIX = 'tapp://clinic/1/';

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

const DESK_PART = '?desk=';
const PAIR_KEY = 'pair=';
const HEX_32_PAIR = /^[0-9a-f]{32}$/;
const HEX_64_DESK = /^[0-9a-f]{64}$/;
/** An IPv4 `a.b.c.d:port` or a bracketed IPv6 `[…]:port`: nothing that names a host. */
const DESK_ADDRESS = /^(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9A-Fa-f:.]+\]):\d{1,5}$/;
const MAX_INVITE_DESK_ADDRESSES = 8;

function deskAddressOk(address: string): boolean {
  if (!DESK_ADDRESS.test(address)) return false;
  const port = Number(address.slice(address.lastIndexOf(':') + 1));
  return Number.isInteger(port) && port > 0 && port < 65536;
}

function encodeInviteDesk(desk: ClinicInviteDesk | undefined): string {
  if (desk === undefined || !HEX_64_DESK.test(desk.endpointId)) return '';
  const addresses = desk.addresses.filter(deskAddressOk).slice(0, MAX_INVITE_DESK_ADDRESSES);
  return addresses.length === 0 ? '' : `desk=${desk.endpointId}/${addresses.join(',')}`;
}

function encodeInvitePairing(pairing: ClinicInvitePairing | undefined): string {
  if (pairing === undefined) return '';
  if (!HEX_32_PAIR.test(pairing.commitment) || !HEX_32_PAIR.test(pairing.secret)) {
    throw new TypeError('a clinic invite pairs with a 16-byte commitment and secret, as lowercase hex');
  }
  return `${PAIR_KEY}${pairing.commitment}.${pairing.secret}`;
}

function decodeInvitePairing(part: string): ClinicInvitePairing | null {
  const [commitment = '', secret = '', extra] = part.split('.');
  if (extra !== undefined || !HEX_32_PAIR.test(commitment) || !HEX_32_PAIR.test(secret)) return null;
  return { commitment, secret };
}

function decodeInviteDesk(part: string): ClinicInviteDesk | null {
  const [endpointId = '', list = ''] = part.split('/');
  if (!HEX_64_DESK.test(endpointId) || part.split('/').length !== 2) return null;
  const addresses = list === '' ? [] : list.split(',');
  if (addresses.length === 0 || addresses.length > MAX_INVITE_DESK_ADDRESSES || !addresses.every(deskAddressOk)) return null;
  return { endpointId, addresses };
}

/**
 * Encodes an invite as `CLINIC_INVITE_PREFIX` followed by unpadded base64url JSON: the signer, the
 * signature and the entry's fields as one array in a fixed order.
 */
export function encodeClinicInvite(invite: ClinicInvite): string {
  // The fields in the signed bytes' order: eleven for a first-format entry, sixteen for a second,
  // seventeen for a third, eighteen for a third that lists its sites.
  const json = JSON.stringify([invite.signed.signer, invite.signed.signature, ...entryFields(invite.signed.entry)]);
  return (
    CLINIC_INVITE_PREFIX +
    toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') +
    query([encodeInviteDesk(invite.desk), encodeInvitePairing(invite.pairing)])
  );
}

/** The parts after the signed entry, `?a=…&b=…`, or nothing; base64url has no `?` or `&`. */
function query(parts: readonly string[]): string {
  const present = parts.filter((part) => part !== '');
  return present.length === 0 ? '' : `?${present.join('&')}`;
}

/**
 * The invite in a scanned or typed text, or null for anything else. Whitespace is ignored and the
 * prefix is matched without regard to case. Its entry is not yet believed: `clinicEntryProblem`
 * decides that.
 */
export function decodeClinicInvite(input: string): ClinicInvite | null {
  const trimmed = input.replace(/\s+/g, '');
  // The prefix without regard to case, as `decodePairingInvite` reads its own: a keyboard or a
  // messaging app that capitalises the first letter turns `tapp://` into `Tapp://`, and the
  // person did nothing wrong (sitting 4, 2026-10-07: refused as unreadable). The payload after
  // it is base64url and stays exactly as typed.
  if (trimmed.slice(0, CLINIC_INVITE_PREFIX.length).toLowerCase() !== CLINIC_INVITE_PREFIX)
    return null;
  // The parts after the signed entry, the desk's (ADR-35 §1 as amended) and its pairing (M59-4):
  // each read when it reads, else dropped.
  const queryAt = trimmed.indexOf('?');
  const signedPart = queryAt === -1 ? trimmed : trimmed.slice(0, queryAt);
  const parts = queryAt === -1 ? [] : trimmed.slice(queryAt + 1).toLowerCase().split('&');
  const deskPart = parts.find((part) => part.startsWith(DESK_PART.slice(1)));
  const pairPart = parts.find((part) => part.startsWith(PAIR_KEY));
  const desk = deskPart === undefined ? null : decodeInviteDesk(deskPart.slice(DESK_PART.length - 1));
  const pairing = pairPart === undefined ? null : decodeInvitePairing(pairPart.slice(PAIR_KEY.length));
  const withDesk = <T extends { signed: SignedClinicEntry }>(
    invite: T,
  ): T & { desk?: ClinicInviteDesk; pairing?: ClinicInvitePairing } => ({
    ...invite,
    ...(desk === null ? {} : { desk }),
    ...(pairing === null ? {} : { pairing }),
  });
  try {
    const padded = signedPart.slice(CLINIC_INVITE_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    const bytes = fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const fields = JSON.parse(new TextDecoder().decode(bytes)) as unknown[];
    if (!Array.isArray(fields) || ![11, 16, 17, 18].includes(fields.length)) return null;
    const [signer, signature, version, clinicKey, name, registration, tierName, activeLimit, backupWindowDays, issuedAt, expiresAt] = fields;
    const common = {
      clinicKey: String(clinicKey),
      name: String(name),
      registration: String(registration),
      tier: { name: String(tierName), activeLimit: activeLimit === null ? null : Number(activeLimit) },
      backupWindowDays: Number(backupWindowDays),
      issuedAt: String(issuedAt),
      expiresAt: String(expiresAt),
    };
    if (fields.length === 11) {
      return withDesk({ signed: { signer: String(signer), signature: String(signature), entry: { version: version as 1, ...common } } });
    }
    const [providerType, hfrCode, authority, number, checks, rails, sites] = fields.slice(11);
    const second = {
      ...common,
      providerType: String(providerType) as ProviderType,
      hfrCode: hfrCode === null ? null : String(hfrCode),
      licence: { authority: String(authority), number: String(number) },
      checks: Array.isArray(checks) ? (checks.map(String) as EntryCheck[]) : [],
    };
    const third = { version: version as 3, ...second, rails: Array.isArray(rails) ? rails.map(String) : [] };
    let entry: ClinicDirectoryEntry = fields.length === 16 ? { version: version as 2, ...second } : third;
    if (fields.length === 18) {
      const read = Array.isArray(sites) ? sites.map(siteEntryFromFields) : [];
      if (read.length === 0 || read.some((site) => site === null)) return null;
      entry = { ...third, sites: read as OperatorEntry[] };
    }
    return withDesk({ signed: { signer: String(signer), signature: String(signature), entry } });
  } catch {
    return null;
  }
}
