import { ed25519, hexToBytes, utf8 } from './deps.js';
import { environment } from './environment.js';
/**
 * Hosts others run, listed and signed (ADR-38 §3 and §4; PLAN M58-2).
 *
 * An **operator entry** is a kind in the one directory of clinics, bridges and plugins, signed by
 * a directory key and checked here, offline, against the keys the app pins
 * (`COSYS_DIRECTORY_KEYS`). It names who runs the hosts, what kind of operator it is, the area it
 * serves, and for each role it holds the URL and the keys a phone checks it by. A phone learns
 * entries without asking a host: the release carries those current when it was built, a
 * provider's listing carries its site entries, and peers pass them on as they do listings
 * (ADR-21 §7). Nothing is fetched from a host to learn a host.
 *
 * **Kinds** (call O6, 2026-11-25): `national`, a public body serving a country; `local`, a local
 * government or an NGO or cooperative backing the platform in its area; and `site`, the relay a
 * verified provider's desk app runs at one of its sites (§4). There is no other. A `national` or
 * `local` entry is signed by the directory key on its own. A `site` entry rides inside its
 * provider's listing and is signed with it (`siteEntriesOf`), so a standalone entry of kind
 * `site` is refused: the signature that lists the clinic is what makes its relay trusted.
 *
 * **Roles:** `relay` (its URL, and for a site the pin of its self-signed certificate and the desk
 * endpoint that stays on as the meeting point), `mailbox` (its URL and the key its tokens verify
 * under) and `models` (a mirror's URL, two pins and when they expire, as ADR-05 §V10 pins ours).
 *
 * **Monotone.** An entry ends by its date or by a signed `revoked` naming its `id`, never by being
 * missing from a list. A renewal is a new entry with the same `id`, so one revocation ends them all.
 *
 * `packages/peer/server/operator-directory.mjs` builds the same bytes in Node and
 * `packages/peer-relay/src/operator.rs` in Rust; `operator-directory-vectors.json` holds all three
 * to them, problems included.
 */
/** The kinds an operator entry may have (call O6). */
export const OPERATOR_KINDS = ['national', 'local', 'site'];
/** The longest an entry may be valid, from `issuedAt` to `expiresAt`, in days. */
export const OPERATOR_ENTRY_MAX_DAYS = 400;
const OPERATOR_ENTRY_CONTEXT = 'tapp-operator-directory/v1';
const OPERATOR_REVOKED_CONTEXT = 'tapp-operator-directory/revoked/v1';
const DAY_MS = 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;
/** An operator entry's id, and an area's country: the one check each, which a record's `operators` reuse. */
export const OPERATOR_ID = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const ID = OPERATOR_ID;
export const OPERATOR_COUNTRY = /^[A-Z]{2}$/;
const COUNTRY = OPERATOR_COUNTRY;
const SUBDIVISION = /^[A-Z]{2}-[A-Z0-9]{1,3}$/;
const PIN = /^[A-Za-z0-9+/]{43}=$/;
const SPKI = /^[A-Za-z0-9+/]{40,400}={0,2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** RFC 3339 in UTC, as the entries are written: `2026-11-27T00:00:00Z`, milliseconds optional. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';
const DNS_HOST = `${LABEL}(\\.${LABEL})+`;
const ADDRESS_HOST = '(\\d{1,3}(\\.\\d{1,3}){3}|\\[[0-9a-f:]+\\])';
const PORT = '(:[0-9]{1,5})?';
/** `https://`, a DNS name, an optional port, nothing else. */
const HOST_URL = new RegExp(`^https://${DNS_HOST}${PORT}$`);
/** A site relay's: the host may be an address, since a desk needs no domain name (§4). */
const SITE_URL = new RegExp(`^https://(${DNS_HOST}|${ADDRESS_HOST})${PORT}$`);
/** A mirror's: a path after the host is allowed. */
const PATH_URL = new RegExp(`^https://${DNS_HOST}${PORT}(/[A-Za-z0-9._~/-]*)?$`);
/** An instant's milliseconds, or NaN unless it is RFC 3339 in UTC and a real moment (no 24:00, no 31 February). */
function instantMs(value) {
    if (typeof value !== 'string' || !INSTANT.test(value))
        return Number.NaN;
    const ms = Date.parse(value);
    return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19)
        ? ms
        : Number.NaN;
}
/** Whether a `YYYY-MM-DD` names a real day. */
function realDay(value) {
    if (typeof value !== 'string' || !DAY.test(value))
        return false;
    const ms = Date.parse(`${value}T00:00:00Z`);
    return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}
/** The entry's fields, in their fixed order, as flat arrays so every language writes the same JSON. */
function entryFields(entry) {
    return [
        entry.version,
        entry.id,
        entry.name,
        entry.kind,
        entry.area.country,
        entry.area.subdivision,
        entry.contact,
        entry.relay === null ? null : [entry.relay.url, entry.relay.certPin, entry.relay.deskEndpoint],
        entry.mailbox === null ? null : [entry.mailbox.url, entry.mailbox.tokenKey],
        entry.models === null
            ? null
            : [entry.models.url, [...entry.models.pins], entry.models.pinsExpire],
        entry.issuedAt,
        entry.expiresAt,
    ];
}
/** The bytes the directory key signs: a context line, then every field as one JSON array. */
export function operatorEntryBytes(entry) {
    return utf8(`${OPERATOR_ENTRY_CONTEXT}\n${JSON.stringify(entryFields(entry))}`);
}
/** The bytes of a site entry inside a listing: the same fields, no context line of its own. */
export function siteEntryFields(entry) {
    return entryFields(entry);
}
/**
 * A site entry from the fields `siteEntryFields` wrote, as a clinic's invite carries them, or null
 * when they are not twelve in that order. Its shape is not yet believed: `siteEntriesOf` decides.
 */
export function siteEntryFromFields(fields) {
    if (!Array.isArray(fields) || fields.length !== 12)
        return null;
    const [version, id, name, kind, country, subdivision, contact, relay, mailbox, models, issuedAt, expiresAt,] = fields;
    const triple = (value, n) => Array.isArray(value) && value.length === n ? value : null;
    const r = triple(relay, 3);
    const m = triple(mailbox, 2);
    const d = triple(models, 3);
    if ((relay !== null && r === null) ||
        (mailbox !== null && m === null) ||
        (models !== null && d === null))
        return null;
    return {
        version: version,
        id: id,
        name: name,
        kind: kind,
        area: { country: country, subdivision: subdivision },
        contact: contact,
        relay: r === null
            ? null
            : {
                url: r[0],
                certPin: r[1],
                deskEndpoint: r[2],
            },
        mailbox: m === null ? null : { url: m[0], tokenKey: m[1] },
        models: d === null
            ? null
            : {
                url: d[0],
                pins: d[1],
                pinsExpire: d[2],
            },
        issuedAt: issuedAt,
        expiresAt: expiresAt,
    };
}
/** The bytes a revocation is signed as. */
export function operatorRevokedBytes(statement) {
    return utf8(`${OPERATOR_REVOKED_CONTEXT}\n${JSON.stringify([statement.version, statement.claim, statement.id, statement.revokedAt])}`);
}
const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const isKind = (value) => typeof value === 'string' && OPERATOR_KINDS.includes(value);
function relayOk(relay, site) {
    if (relay === null)
        return !site;
    if (typeof relay !== 'object' || relay === undefined)
        return false;
    const { url, certPin, deskEndpoint } = relay;
    if (site) {
        return (typeof url === 'string' &&
            SITE_URL.test(url) &&
            typeof certPin === 'string' &&
            PIN.test(certPin) &&
            typeof deskEndpoint === 'string' &&
            HEX64.test(deskEndpoint));
    }
    return typeof url === 'string' && HOST_URL.test(url) && certPin === null && deskEndpoint === null;
}
function mailboxOk(mailbox) {
    if (mailbox === null)
        return true;
    if (typeof mailbox !== 'object' || mailbox === undefined)
        return false;
    const { url, tokenKey } = mailbox;
    return (typeof url === 'string' &&
        HOST_URL.test(url) &&
        typeof tokenKey === 'string' &&
        SPKI.test(tokenKey));
}
function modelsOk(models) {
    if (models === null)
        return true;
    if (typeof models !== 'object' || models === undefined)
        return false;
    const { url, pins, pinsExpire } = models;
    return (typeof url === 'string' &&
        PATH_URL.test(url) &&
        Array.isArray(pins) &&
        pins.length === 2 &&
        pins.every((pin) => typeof pin === 'string' && PIN.test(pin)) &&
        pins[0] !== pins[1] &&
        realDay(pinsExpire));
}
/** The entry's shape, whatever its kind says: `'kind'` for a kind O6 does not allow. */
function shapeProblem(entry) {
    if (typeof entry !== 'object' || entry === null)
        return 'shape';
    const e = entry;
    if (e.version !== 1 || typeof e.id !== 'string' || !ID.test(e.id))
        return 'shape';
    if (!text(e.name, 120) || !text(e.contact, 200))
        return 'shape';
    if (!isKind(e.kind))
        return 'kind';
    const area = e.area;
    if (typeof area !== 'object' ||
        area === null ||
        typeof area.country !== 'string' ||
        !COUNTRY.test(area.country)) {
        return 'shape';
    }
    if (!(area.subdivision === null ||
        (typeof area.subdivision === 'string' &&
            SUBDIVISION.test(area.subdivision) &&
            area.subdivision.startsWith(`${area.country}-`)))) {
        return 'shape';
    }
    const site = e.kind === 'site';
    if (!relayOk(e.relay, site) || !mailboxOk(e.mailbox) || !modelsOk(e.models))
        return 'shape';
    // A site runs a relay and nothing else; a listed operator holds at least one role.
    if (site && (e.mailbox !== null || e.models !== null))
        return 'shape';
    if (!site && e.relay === null && e.mailbox === null && e.models === null)
        return 'shape';
    if (Number.isNaN(instantMs(e.issuedAt)) || Number.isNaN(instantMs(e.expiresAt)))
        return 'shape';
    return null;
}
/** The dates: at most 400 days apart, and in force at `now`, with a day's grace either side. */
function datesProblem(entry, now) {
    const issued = Date.parse(entry.issuedAt);
    const expires = Date.parse(entry.expiresAt);
    if (expires <= issued || expires - issued > OPERATOR_ENTRY_MAX_DAYS * DAY_MS)
        return 'too_long';
    if (issued > now + DAY_MS)
        return 'not_yet';
    if (expires < now - DAY_MS)
        return 'expired';
    return null;
}
function verifies(signature, bytes, signer) {
    if (!HEX128.test(signature))
        return false;
    try {
        return ed25519.verify(hexToBytes(signature), bytes, hexToBytes(signer));
    }
    catch {
        return false;
    }
}
/**
 * Checks a standalone entry against the directory keys the app pins, the revocations it holds and
 * the clock, offline. Only `national` and `local` stand alone; a site rides in its listing.
 */
export function operatorEntryProblem(signed, trustedSigners, revocations = [], now = environment().now()) {
    const shape = shapeProblem(signed?.entry);
    if (shape !== null)
        return shape;
    const { entry } = signed;
    if (entry.kind === 'site')
        return 'site_alone';
    if (typeof signed.signer !== 'string' ||
        !HEX64.test(signed.signer) ||
        !trustedSigners.includes(signed.signer)) {
        return 'signer';
    }
    if (typeof signed.signature !== 'string' ||
        !verifies(signed.signature, operatorEntryBytes(entry), signed.signer)) {
        return 'signature';
    }
    const dates = datesProblem(entry, now);
    if (dates !== null)
        return dates;
    if (revokedAt(entry.id, revocations, trustedSigners, now) !== null)
        return 'revoked';
    return null;
}
export function operatorRevokedProblem(signed, trustedSigners) {
    const s = signed?.statement;
    if (typeof s !== 'object' ||
        s === null ||
        s.version !== 1 ||
        s.claim !== 'revoked' ||
        typeof s.id !== 'string' ||
        !ID.test(s.id) ||
        Number.isNaN(instantMs(s.revokedAt))) {
        return 'shape';
    }
    if (typeof signed.signer !== 'string' ||
        !HEX64.test(signed.signer) ||
        !trustedSigners.includes(signed.signer)) {
        return 'signer';
    }
    if (typeof signed.signature !== 'string' ||
        !verifies(signed.signature, operatorRevokedBytes(signed.statement), signed.signer)) {
        return 'signature';
    }
    return null;
}
/** When a believed revocation in force at `now` ended `id`, the earliest, or null. */
function revokedAt(id, revocations, trustedSigners, now) {
    let earliest = null;
    for (const r of revocations) {
        if (r?.statement?.id !== id || operatorRevokedProblem(r, trustedSigners) !== null)
            continue;
        if (Date.parse(r.statement.revokedAt) > now)
            continue;
        if (earliest === null || Date.parse(r.statement.revokedAt) < Date.parse(earliest))
            earliest = r.statement.revokedAt;
    }
    return earliest;
}
/** The entries a phone may use at `now`: each believed, in force and not revoked. */
export function verifiedOperators(entries, revocations, trustedSigners, now = environment().now()) {
    return entries
        .filter((signed) => operatorEntryProblem(signed, trustedSigners, revocations, now) === null)
        .map((signed) => signed.entry);
}
/**
 * **The entries valid as of the newest dated list held** (PLAN M63-3; `valid_asOf_positive`):
 * `verifiedOperators` over the revocations the phone holds and those the list carries, with the
 * date they are read as of. With no list, `asOf` is `null`: the answer then rests on no revocation
 * having reached the phone (`valid_asks_absence`), and whoever shows it says so.
 */
export function verifiedOperatorsAsOf(entries, revocations, list, trustedSigners, now = environment().now()) {
    return {
        entries: verifiedOperators(entries, list === null ? revocations : [...revocations, ...list.revocations], trustedSigners, now),
        asOf: list?.issuedAt ?? null,
    };
}
/**
 * The signed entries that hold, as `verifiedOperators` reads them, kept with their signatures, so a
 * phone can keep and pass on what it believed (PLAN M58-6: entries that arrive beside a record).
 */
export function verifiedSignedOperators(entries, revocations, trustedSigners, now = environment().now()) {
    return entries.filter((signed) => operatorEntryProblem(signed, trustedSigners, revocations, now) ===
        null);
}
/**
 * **A site's relay as a bind names it** (ADR-38 §4; PLAN M58-4): its URL with the pin of its
 * certificate's key after it (`#pin=…`), so the endpoint trusts the desk's own certificate by that
 * pin alone (`cert_pin.rs` in `packages/peer-iroh/rust`). Null for an entry that is not a site with
 * a relay.
 */
export function siteRelayUrl(entry) {
    if (entry.kind !== 'site' || entry.relay === null || entry.relay.certPin === null)
        return null;
    return `${entry.relay.url}#pin=${entry.relay.certPin}`;
}
/**
 * **The relays a phone may reach beside the one `endpoint.ts` names** (ADR-38 §3, call O1; PLAN
 * M58-3, M58-4): those of the entries `verifiedOperators` answered, national and local, and of the
 * sites in a listing `siteEntriesOf` answered, each named with its pin (`siteRelayUrl`), each once,
 * in the order given. Pass only what those returned: this reads no signature itself.
 * `check-no-egress.mjs` holds the sync to that.
 */
export function operatorRelayUrls(verified) {
    const out = [];
    for (const entry of verified) {
        const url = entry.kind === 'site' ? siteRelayUrl(entry) : (entry.relay?.url ?? null);
        if (url !== null && !out.includes(url))
            out.push(url);
    }
    return out;
}
/**
 * The site entries a provider's listing carries (ADR-38 §4), once the listing itself has been
 * checked: each must be of kind `site`, well formed, and in force at `now` within the listing's own
 * dates. The listing's signature covers them, so they carry none of their own.
 */
export function siteEntriesOf(sites, listing, now = environment().now()) {
    if (sites === undefined)
        return [];
    const out = [];
    for (const site of sites) {
        if (shapeProblem(site) !== null)
            continue;
        const entry = site;
        if (entry.kind !== 'site' || datesProblem(entry, now) !== null)
            continue;
        if (Date.parse(entry.issuedAt) < Date.parse(listing.issuedAt) - DAY_MS)
            continue;
        if (Date.parse(entry.expiresAt) > Date.parse(listing.expiresAt))
            continue;
        out.push(entry);
    }
    return out;
}
/** Whether a site entry is well formed, for the listing's own shape check. */
export function siteEntryShapeOk(site) {
    return shapeProblem(site) === null && site.kind === 'site';
}
