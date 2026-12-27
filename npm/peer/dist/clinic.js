import { ed25519, fromBase64, hexToBytes, toBase64, utf8 } from './deps.js';
import { environment } from './environment.js';
import { siteEntryFields, siteEntryFromFields, siteEntryShapeOk } from './operator-directory.js';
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
export function clinicGrant(clinicKey, share) {
    return {
        peer: clinicKey,
        view: 'full',
        ...(share.kinds === undefined ? {} : { kinds: [...share.kinds] }),
        ...(share.from === undefined ? {} : { from: share.from }),
        ...(share.to === undefined ? {} : { to: share.to }),
        attachments: share.attachments,
    };
}
/**
 * The provider types the directory operator verifies (ADR-29 §2's packs; ADR-20 §3 as amended 2026-11-04), and
 * the council whose number the operator checked for each before signing (PLAN M43-0): the Nepal
 * Medical Council for a clinic or hospital, the Nepal Pharmacy Council for a pharmacy, the Nepal
 * Health Professional Council for a lab, therapy or diet provider; none for a gym or a service
 * provider, whose people sign as themselves (ADR-29 §7, AGENTS.md rule 11 as widened 2026-11-05).
 */
export const PROVIDER_TYPES = ['clinic', 'hospital', 'pharmacy', 'lab', 'therapy', 'diet', 'gym', 'service'];
export const COUNCILS = ['nmc', 'npc', 'nhpc', 'nnc', 'namc'];
export const COUNCIL_FOR = {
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
export const ENTRY_CHECKS = ['registration', 'hfr', 'licence', ...COUNCILS.map((council) => `council:${council}`)];
/** The rails a listed payee accepts a request to pay on: none before the third format. */
export function payRailsOf(entry) {
    return entry.version === 3 ? entry.rails : [];
}
/** Whether a v2 entry's checks name the council its provider type is checked against. */
export function councilChecked(entry) {
    const council = COUNCIL_FOR[entry.providerType];
    return council === null || entry.checks.includes(`council:${council}`);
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
export function clinicEntryBytes(entry) {
    return utf8(`${CLINIC_ENTRY_CONTEXT}\n${JSON.stringify(entryFields(entry))}`);
}
/** The entry's fields in their fixed order: the first format's nine, the second's five, the third's rails. */
function entryFields(entry) {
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
    if (entry.version === 1)
        return common;
    const second = [...common, entry.providerType, entry.hfrCode, entry.licence.authority, entry.licence.number, entry.checks];
    if (entry.version === 2)
        return second;
    // The sites only when there are any (2026-11-27), so a listing without them is the bytes it was.
    return [...second, entry.rails, ...(entry.sites === undefined ? [] : [entry.sites.map(siteEntryFields)])];
}
function entryShapeOk(entry) {
    const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
    const common = (entry.version === 1 || entry.version === 2 || entry.version === 3) &&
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
    if (!common || entry.version === 1)
        return common;
    return (PROVIDER_TYPES.includes(entry.providerType) &&
        (entry.hfrCode === null || /^[0-9A-Za-z-]{1,20}$/.test(entry.hfrCode)) &&
        text(entry.licence?.authority, 60) &&
        text(entry.licence?.number, 60) &&
        Array.isArray(entry.checks) &&
        entry.checks.every((check) => ENTRY_CHECKS.includes(check)) &&
        entry.checks.join('|') === ENTRY_CHECKS.filter((check) => entry.checks.includes(check)).join('|') &&
        councilChecked(entry) &&
        (entry.version === 2 ||
            (Array.isArray(entry.rails) &&
                entry.rails.length <= 8 &&
                entry.rails.every((rail) => typeof rail === 'string' && /^[a-z0-9-]{2,32}$/.test(rail)) &&
                new Set(entry.rails).size === entry.rails.length &&
                (entry.sites === undefined || sitesOk(entry.sites)))));
}
/** A listing's sites: one to eight well-formed site entries with distinct ids (ADR-38 §4). */
function sitesOk(sites) {
    return (Array.isArray(sites) &&
        sites.length > 0 &&
        sites.length <= 8 &&
        sites.every(siteEntryShapeOk) &&
        new Set(sites.map((site) => site.id)).size === sites.length);
}
/**
 * Checks a signed entry against the directory keys the app trusts and the clock, offline. The
 * pairing route shows nothing about a clinic until this says `null`.
 */
export function clinicEntryProblem(signed, trustedSigners, now = environment().now()) {
    const { entry } = signed;
    if (typeof entry !== 'object' || entry === null || !entryShapeOk(entry))
        return 'shape';
    if (!HEX64.test(signed.signer) || !trustedSigners.includes(signed.signer))
        return 'signer';
    if (!/^[0-9a-f]{128}$/.test(signed.signature))
        return 'signature';
    if (!ed25519.verify(hexToBytes(signed.signature), clinicEntryBytes(entry), hexToBytes(signed.signer))) {
        return 'signature';
    }
    const issued = Date.parse(entry.issuedAt);
    const expires = Date.parse(entry.expiresAt);
    if (expires - issued > CLINIC_ENTRY_MAX_DAYS * 86_400_000 || expires <= issued)
        return 'too_long';
    // A day's grace either side, for a phone whose clock is a little wrong.
    if (issued > now + 86_400_000)
        return 'not_yet';
    if (expires < now - 86_400_000)
        return 'expired';
    return null;
}
/**
 * The string the clinic's desk shows as a QR and a long code (PLAN M13-D3): the signed entry,
 * so a phone can verify the clinic with no network. The entry's key is the clinic's identity,
 * the one every device of the clinic holds (ADR-20 §3). One line, URL-shaped, like a person's
 * invite.
 */
export const CLINIC_INVITE_PREFIX = 'tapp://clinic/1/';
const DESK_PART = '?desk=';
const PAIR_KEY = 'pair=';
const HEX_32_PAIR = /^[0-9a-f]{32}$/;
const HEX_64_DESK = /^[0-9a-f]{64}$/;
/** An IPv4 `a.b.c.d:port` or a bracketed IPv6 `[…]:port`: nothing that names a host. */
const DESK_ADDRESS = /^(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9A-Fa-f:.]+\]):\d{1,5}$/;
const MAX_INVITE_DESK_ADDRESSES = 8;
function deskAddressOk(address) {
    if (!DESK_ADDRESS.test(address))
        return false;
    const port = Number(address.slice(address.lastIndexOf(':') + 1));
    return Number.isInteger(port) && port > 0 && port < 65536;
}
function encodeInviteDesk(desk) {
    if (desk === undefined || !HEX_64_DESK.test(desk.endpointId))
        return '';
    const addresses = desk.addresses.filter(deskAddressOk).slice(0, MAX_INVITE_DESK_ADDRESSES);
    return addresses.length === 0 ? '' : `desk=${desk.endpointId}/${addresses.join(',')}`;
}
function encodeInvitePairing(pairing) {
    if (pairing === undefined)
        return '';
    if (!HEX_32_PAIR.test(pairing.commitment) || !HEX_32_PAIR.test(pairing.secret)) {
        throw new TypeError('a clinic invite pairs with a 16-byte commitment and secret, as lowercase hex');
    }
    return `${PAIR_KEY}${pairing.commitment}.${pairing.secret}`;
}
function decodeInvitePairing(part) {
    const [commitment = '', secret = '', extra] = part.split('.');
    if (extra !== undefined || !HEX_32_PAIR.test(commitment) || !HEX_32_PAIR.test(secret))
        return null;
    return { commitment, secret };
}
function decodeInviteDesk(part) {
    const [endpointId = '', list = ''] = part.split('/');
    if (!HEX_64_DESK.test(endpointId) || part.split('/').length !== 2)
        return null;
    const addresses = list === '' ? [] : list.split(',');
    if (addresses.length === 0 || addresses.length > MAX_INVITE_DESK_ADDRESSES || !addresses.every(deskAddressOk))
        return null;
    return { endpointId, addresses };
}
/**
 * Encodes an invite as `CLINIC_INVITE_PREFIX` followed by unpadded base64url JSON: the signer, the
 * signature and the entry's fields as one array in a fixed order.
 */
export function encodeClinicInvite(invite) {
    // The fields in the signed bytes' order: eleven for a first-format entry, sixteen for a second,
    // seventeen for a third, eighteen for a third that lists its sites.
    const json = JSON.stringify([invite.signed.signer, invite.signed.signature, ...entryFields(invite.signed.entry)]);
    return (CLINIC_INVITE_PREFIX +
        toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') +
        query([encodeInviteDesk(invite.desk), encodeInvitePairing(invite.pairing)]));
}
/** The parts after the signed entry, `?a=…&b=…`, or nothing; base64url has no `?` or `&`. */
function query(parts) {
    const present = parts.filter((part) => part !== '');
    return present.length === 0 ? '' : `?${present.join('&')}`;
}
/**
 * The invite in a scanned or typed text, or null for anything else. Whitespace is ignored and the
 * prefix is matched without regard to case. Its entry is not yet believed: `clinicEntryProblem`
 * decides that.
 */
export function decodeClinicInvite(input) {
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
    const withDesk = (invite) => ({
        ...invite,
        ...(desk === null ? {} : { desk }),
        ...(pairing === null ? {} : { pairing }),
    });
    try {
        const padded = signedPart.slice(CLINIC_INVITE_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
        const bytes = fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
        const fields = JSON.parse(new TextDecoder().decode(bytes));
        if (!Array.isArray(fields) || ![11, 16, 17, 18].includes(fields.length))
            return null;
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
            return withDesk({ signed: { signer: String(signer), signature: String(signature), entry: { version: version, ...common } } });
        }
        const [providerType, hfrCode, authority, number, checks, rails, sites] = fields.slice(11);
        const second = {
            ...common,
            providerType: String(providerType),
            hfrCode: hfrCode === null ? null : String(hfrCode),
            licence: { authority: String(authority), number: String(number) },
            checks: Array.isArray(checks) ? checks.map(String) : [],
        };
        const third = { version: version, ...second, rails: Array.isArray(rails) ? rails.map(String) : [] };
        let entry = fields.length === 16 ? { version: version, ...second } : third;
        if (fields.length === 18) {
            const read = Array.isArray(sites) ? sites.map(siteEntryFromFields) : [];
            if (read.length === 0 || read.some((site) => site === null))
                return null;
            entry = { ...third, sites: read };
        }
        return withDesk({ signed: { signer: String(signer), signature: String(signature), entry } });
    }
    catch {
        return null;
    }
}
