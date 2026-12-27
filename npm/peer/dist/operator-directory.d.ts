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
export declare const OPERATOR_KINDS: readonly ["national", "local", "site"];
export type OperatorKind = (typeof OPERATOR_KINDS)[number];
/** A relay an operator runs. */
export interface OperatorRelay {
    /** `https://` and a host: a DNS name for `national` and `local`, an address allowed for a site. */
    readonly url: string;
    /** A site's: the SHA-256 of its certificate's SubjectPublicKeyInfo, base64; null otherwise. */
    readonly certPin: string | null;
    /** A site's: the endpoint id of the desk that stays on, lowercase hex; null otherwise. */
    readonly deskEndpoint: string | null;
}
/** A mailbox an operator runs. */
export interface OperatorMailbox {
    /** `https://` and a DNS name. */
    readonly url: string;
    /** The key its tokens verify under: the ES256 public key's SubjectPublicKeyInfo, base64. */
    readonly tokenKey: string;
}
/** A model mirror an operator runs (ADR-05 §V10 as amended 2026-11-25, call O7). */
export interface OperatorModels {
    /** `https://`, a DNS name, and a path where the files are. */
    readonly url: string;
    /** Two pins, the key in use and a backup: SHA-256 of each SubjectPublicKeyInfo, base64. */
    readonly pins: readonly [string, string];
    /** When the pins stop being enforced, `YYYY-MM-DD`. */
    readonly pinsExpire: string;
}
/** An operator, as the directory key lists it. */
export interface OperatorEntry {
    /** The entry format; only `1` exists. */
    readonly version: 1;
    /** The operator's id: a renewal keeps it, and a `revoked` names it. 3 to 64 of `a-z`, `0-9`, `-`. */
    readonly id: string;
    /** Who runs the hosts, as the operator recorded it (1 to 120 characters). */
    readonly name: string;
    readonly kind: OperatorKind;
    /** The area: an ISO 3166-1 country code, and an ISO 3166-2 subdivision of it or null. */
    readonly area: {
        readonly country: string;
        readonly subdivision: string | null;
    };
    /** How to reach whoever runs it (1 to 200 characters). */
    readonly contact: string;
    readonly relay: OperatorRelay | null;
    readonly mailbox: OperatorMailbox | null;
    readonly models: OperatorModels | null;
    /** When it was signed, and when it stops verifying: RFC 3339 in UTC, at most 400 days apart. */
    readonly issuedAt: string;
    readonly expiresAt: string;
}
/** An entry with the directory key's signature over it. */
export interface SignedOperatorEntry {
    readonly entry: OperatorEntry;
    /** The directory key, lowercase hex. Must be one the app pins. */
    readonly signer: string;
    /** Ed25519 over `operatorEntryBytes(entry)`, lowercase hex. */
    readonly signature: string;
}
/** The directory key's statement that an operator is no longer listed, from `revokedAt`. */
export interface OperatorRevokedStatement {
    readonly version: 1;
    readonly claim: 'revoked';
    readonly id: string;
    readonly revokedAt: string;
}
export interface SignedOperatorRevoked {
    readonly statement: OperatorRevokedStatement;
    readonly signer: string;
    readonly signature: string;
}
/** The longest an entry may be valid, from `issuedAt` to `expiresAt`, in days. */
export declare const OPERATOR_ENTRY_MAX_DAYS = 400;
/** An operator entry's id, and an area's country: the one check each, which a record's `operators` reuse. */
export declare const OPERATOR_ID: RegExp;
export declare const OPERATOR_COUNTRY: RegExp;
/** The bytes the directory key signs: a context line, then every field as one JSON array. */
export declare function operatorEntryBytes(entry: OperatorEntry): Uint8Array;
/** The bytes of a site entry inside a listing: the same fields, no context line of its own. */
export declare function siteEntryFields(entry: OperatorEntry): unknown[];
/**
 * A site entry from the fields `siteEntryFields` wrote, as a clinic's invite carries them, or null
 * when they are not twelve in that order. Its shape is not yet believed: `siteEntriesOf` decides.
 */
export declare function siteEntryFromFields(fields: unknown): OperatorEntry | null;
/** The bytes a revocation is signed as. */
export declare function operatorRevokedBytes(statement: OperatorRevokedStatement): Uint8Array;
/** Why an entry is refused, or `null` when it is believed. */
export type OperatorEntryProblem = 'shape' | 'kind' | 'site_alone' | 'signer' | 'signature' | 'too_long' | 'not_yet' | 'expired' | 'revoked';
/**
 * Checks a standalone entry against the directory keys the app pins, the revocations it holds and
 * the clock, offline. Only `national` and `local` stand alone; a site rides in its listing.
 */
export declare function operatorEntryProblem(signed: SignedOperatorEntry, trustedSigners: readonly string[], revocations?: readonly SignedOperatorRevoked[], now?: number): OperatorEntryProblem | null;
/** Why a revocation is not believed, or `null` when it is. */
export type OperatorRevokedProblem = 'shape' | 'signer' | 'signature';
export declare function operatorRevokedProblem(signed: SignedOperatorRevoked, trustedSigners: readonly string[]): OperatorRevokedProblem | null;
/** The entries a phone may use at `now`: each believed, in force and not revoked. */
export declare function verifiedOperators(entries: readonly SignedOperatorEntry[], revocations: readonly SignedOperatorRevoked[], trustedSigners: readonly string[], now?: number): readonly OperatorEntry[];
/**
 * **A dated revocation list** (ADR-38 §3 as amended 2026-11-27; PLAN M63-3): the operators'
 * revocations a catalogue index carries (`@cosys/plugins/catalogue-index`), and the time it was
 * issued, read from an index the caller verified against the directory keys. Each revocation is
 * still checked here, as any revocation is.
 */
export interface RevocationList {
    readonly issuedAt: string;
    readonly revocations: readonly SignedOperatorRevoked[];
}
/**
 * **The entries valid as of the newest dated list held** (PLAN M63-3; `valid_asOf_positive`):
 * `verifiedOperators` over the revocations the phone holds and those the list carries, with the
 * date they are read as of. With no list, `asOf` is `null`: the answer then rests on no revocation
 * having reached the phone (`valid_asks_absence`), and whoever shows it says so.
 */
export declare function verifiedOperatorsAsOf(entries: readonly SignedOperatorEntry[], revocations: readonly SignedOperatorRevoked[], list: RevocationList | null, trustedSigners: readonly string[], now?: number): {
    readonly entries: readonly OperatorEntry[];
    readonly asOf: string | null;
};
/**
 * The signed entries that hold, as `verifiedOperators` reads them, kept with their signatures, so a
 * phone can keep and pass on what it believed (PLAN M58-6: entries that arrive beside a record).
 */
export declare function verifiedSignedOperators(entries: readonly unknown[], revocations: readonly SignedOperatorRevoked[], trustedSigners: readonly string[], now?: number): readonly SignedOperatorEntry[];
/**
 * **A site's relay as a bind names it** (ADR-38 §4; PLAN M58-4): its URL with the pin of its
 * certificate's key after it (`#pin=…`), so the endpoint trusts the desk's own certificate by that
 * pin alone (`cert_pin.rs` in `packages/peer-iroh/rust`). Null for an entry that is not a site with
 * a relay.
 */
export declare function siteRelayUrl(entry: OperatorEntry): string | null;
/**
 * **The relays a phone may reach beside the one `endpoint.ts` names** (ADR-38 §3, call O1; PLAN
 * M58-3, M58-4): those of the entries `verifiedOperators` answered, national and local, and of the
 * sites in a listing `siteEntriesOf` answered, each named with its pin (`siteRelayUrl`), each once,
 * in the order given. Pass only what those returned: this reads no signature itself.
 * `check-no-egress.mjs` holds the sync to that.
 */
export declare function operatorRelayUrls(verified: readonly OperatorEntry[]): readonly string[];
/**
 * The site entries a provider's listing carries (ADR-38 §4), once the listing itself has been
 * checked: each must be of kind `site`, well formed, and in force at `now` within the listing's own
 * dates. The listing's signature covers them, so they carry none of their own.
 */
export declare function siteEntriesOf(sites: readonly unknown[] | undefined, listing: {
    readonly issuedAt: string;
    readonly expiresAt: string;
}, now?: number): readonly OperatorEntry[];
/** Whether a site entry is well formed, for the listing's own shape check. */
export declare function siteEntryShapeOk(site: unknown): boolean;
