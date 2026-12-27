/**
 * The catalogue: a plugin's listing, signed by the catalogue's operator (ADR-21 §4, §7; PLAN
 * M22-1).
 *
 * A marketplace plugin runs only under a listing the operator signed with the directory key, the
 * same key that lists clinics and bridges (ADR-20 §3), and the apps pin that key, not this
 * package (`trustedSigners`). **A listing is the manifest and who stands behind it**: the plugin's
 * manifest, whose module SHA-256 the host checks on every load (`host.ts`), the provider's name
 * and the regulatory approval it holds for what the plugin does (§4), its name and one line in
 * each language saying what it does, and the dates it is valid between. Nothing in it is code.
 *
 * **A listing is believed offline, by anyone who holds it.** It is self-authenticating, so it may
 * arrive from anywhere: a link or a code the provider hands out, a QR trigger, or another phone
 * in a direct session (founder, 2026-10-25). Where it came from changes nothing; the signature,
 * the dates and the revocations decide.
 *
 * **A revocation is a signed statement too** (§4): the operator's word that a plugin is no longer
 * listed, from a moment. It ends every listing of that plugin issued at or before that moment, so
 * a provider that meets the standards again is listed by a new listing, issued later. A revoked
 * plugin stops loading at the next start; what the patient already shared with its provider is
 * the patient's to end (ADR-16).
 *
 * The operator signs with `server/catalogue-cli.mjs`, which builds the same bytes in Node; the
 * vectors in `listing-vectors.json` hold the two to each other.
 *
 * @module
 */
import { toBase64, fromBase64 } from '@cosys/crypto/base64';
import { hexToBytes, sha256Hex } from '@cosys/crypto/hash';
import { verifySignature } from '@cosys/crypto/signing';
import { z } from 'zod';

import { manifestSchema, type PluginManifest } from './manifest.ts';

/** How long a listing may be valid, at most; a longer one is refused whoever signed it. */
export const LISTING_MAX_DAYS = 400;
/** The context line a listing's signature is over, before the listing. */
export const LISTING_CONTEXT = 'tapp-plugin-listing/v1';
/** The context line a revocation's signature is over, before the statement. */
export const REVOKED_CONTEXT = 'tapp-plugin-listing/revoked/v1';
/** The link a provider hands out: `tapp://plugin/1/` and the signed listing as base64url JSON. */
export const LISTING_LINK_PREFIX = 'tapp://plugin/1/';

const DAY = 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((text) => text.trim() !== '', { message: 'empty' });
const instant = z.string().refine((text) => !Number.isNaN(Date.parse(text)), {
  message: 'not ISO 8601',
});

/**
 * The App Store's age bands (4.7.5; ADR-21 call 9, founder 2026-11-27), youngest first. A listing
 * carries one, and the phone turns on only a plugin at or below the app's own band.
 */
export const AGE_BANDS = ['4+', '9+', '12+', '17+'] as const;
export type AgeBand = (typeof AGE_BANDS)[number];

/** A plugin's listing: the manifest, who provides it and on what approval, what it does, its dates. */
export interface PluginListing {
  version: 1;
  manifest: PluginManifest;
  provider: { name: string; approval: string };
  name: { en: string; ne: string };
  summary: { en: string; ne: string };
  issuedAt: string;
  expiresAt: string;
  /**
   * The plugin's age band (App Store 4.7.5). Required of every listing signed from 2026-11-27
   * (`catalogue-cli.mjs`); a listing signed before carries none, verifies as before, and is not
   * turned on (`ageGateProblem`).
   */
  ageRating?: AgeBand;
  /**
   * Where a report about this plugin goes (App Store 4.7.1; ADR-21 call 8): an e-mail address or
   * an `https:` page the provider answers at. Absent, the app's own operator contact is used.
   */
  contact?: string;
}

/** A listing as the catalogue accepts it, strict; a core plugin is never listed. */
export const listingSchema: z.ZodType<PluginListing> = z
  .object({
    version: z.literal(1),
    /** A listed plugin's manifest names its provider by key; `core` is never listed. */
    manifest: manifestSchema.refine((manifest) => manifest.provider !== 'core', {
      message: 'a core plugin is pinned in the build, not listed',
    }),
    provider: z
      .object({
        /** The provider as the operator checked it. */
        name: line(120),
        /** The regulatory approval or licence the provider holds for what the plugin does (§4). */
        approval: line(120),
      })
      .strict(),
    /** The plugin's name as the patient sees it, in each language. */
    name: z.object({ en: line(60), ne: line(60) }).strict(),
    /** What the plugin does, in each language, read by the patient before turning it on. */
    summary: z.object({ en: line(280), ne: line(280) }).strict(),
    issuedAt: instant,
    expiresAt: instant,
    ageRating: z.enum(AGE_BANDS).optional(),
    contact: z
      .string()
      .max(200)
      .refine((text) => CONTACT.test(text), { message: 'an e-mail address or an https: page' })
      .optional(),
  })
  .strict();

/** An e-mail address, or a page on `https:`. Nothing else is a contact a report can be sent to. */
const CONTACT = /^(?:[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+|https:\/\/[^\s<>]+)$/;

/**
 * Why a believed listing may not be turned on in an app of `appBand`, or `null` (App Store 4.7.5;
 * ADR-21 call 9). `above`: its band is older than the app's. `unrated`: it carries none, as a
 * listing signed before 2026-11-27 does, so the app cannot say it is within its band.
 */
export function ageGateProblem(
  listing: Pick<PluginListing, 'ageRating'>,
  appBand: AgeBand,
): 'above' | 'unrated' | null {
  if (listing.ageRating === undefined) return 'unrated';
  return AGE_BANDS.indexOf(listing.ageRating) > AGE_BANDS.indexOf(appBand) ? 'above' : null;
}


/** A listing with the directory key's signature over it. */
export interface SignedListing {
  readonly listing: PluginListing;
  /** The directory key that signed it, hex. */
  readonly signer: string;
  /** Ed25519 over `listingBytes(listing)`, hex. */
  readonly signature: string;
}

/** A statement ending every listing of a plugin issued at or before a moment. */
export interface Revocation {
  readonly version: 1;
  readonly claim: 'revoked';
  /** The plugin's id: every listing of it issued at or before `revokedAt` ends. */
  readonly plugin: string;
  readonly revokedAt: string;
}

/** A revocation with the directory key's signature over it. */
export interface SignedRevocation {
  readonly statement: Revocation;
  readonly signer: string;
  readonly signature: string;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/**
 * A value as canonical JSON: object keys sorted, nothing else changed. A listing is parsed and
 * re-written as it passes between phones, so sorted keys are what make its bytes the same on
 * every phone whatever order a writer used. `server/listing.mjs` does the same, and so does a
 * form's listing (`@cosys/forms`).
 */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, child]) => child !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, child]) => `${JSON.stringify(key)}:${canonical(child)}`).join(',')}}`;
}

/** The bytes the operator signs: the context line, then the listing as canonical JSON. */
export function listingBytes(listing: PluginListing): Uint8Array {
  return utf8(`${LISTING_CONTEXT}\n${canonical(listing)}`);
}

/** The bytes a revocation's signature covers: the context line and its fields in a fixed order. */
export function revocationBytes(statement: Revocation): Uint8Array {
  return utf8(
    `${REVOKED_CONTEXT}\n${JSON.stringify([
      statement.version,
      statement.claim,
      statement.plugin,
      statement.revokedAt,
    ])}`,
  );
}

/** A listing's name on the wire and in storage: the SHA-256 of its signed bytes, hex. */
export function listingDigest(signed: SignedListing): string {
  return sha256Hex(listingBytes(signed.listing));
}

/** Why a listing is not believed, or `null` when it is. */
export type ListingProblem =
  'shape' | 'signer' | 'signature' | 'not_yet' | 'expired' | 'too_long' | 'revoked';

/** Whether `signature` over `bytes` is one of `trustedSigners`': the signer, then the signature. */
export function signedBy(
  signature: unknown,
  bytes: () => Uint8Array,
  signer: unknown,
  trustedSigners: readonly string[],
): 'signer' | 'signature' | null {
  if (typeof signer !== 'string' || !HEX64.test(signer) || !trustedSigners.includes(signer))
    return 'signer';
  if (typeof signature !== 'string' || !HEX128.test(signature)) return 'signature';
  return verifySignature(hexToBytes(signature), bytes(), hexToBytes(signer)) ? null : 'signature';
}

/** Whether a revocation is the operator's, so that it may end a listing. */
export function revocationValid(
  signed: SignedRevocation,
  trustedSigners: readonly string[],
): boolean {
  const statement = signed?.statement;
  if (
    statement?.version !== 1 ||
    statement.claim !== 'revoked' ||
    typeof statement.plugin !== 'string' ||
    typeof statement.revokedAt !== 'string' ||
    Number.isNaN(Date.parse(statement.revokedAt))
  ) {
    return false;
  }
  return (
    signedBy(signed.signature, () => revocationBytes(statement), signed.signer, trustedSigners) ===
    null
  );
}

/**
 * Checks a listing against the keys the app trusts, the revocations it holds and the clock,
 * offline. A plugin is shown, fetched or run only while this says `null`; a revocation that does
 * not verify is ignored, as a listing that does not verify is.
 */
export function listingProblem(
  signed: SignedListing,
  trustedSigners: readonly string[],
  revocations: readonly SignedRevocation[],
  now: number = Date.now(),
): ListingProblem | null {
  if (typeof signed !== 'object' || signed === null) return 'shape';
  if (!listingSchema.safeParse(signed.listing).success) return 'shape';
  const { listing } = signed;
  const problem = signedBy(
    signed.signature,
    () => listingBytes(listing),
    signed.signer,
    trustedSigners,
  );
  if (problem !== null) return problem;
  return termProblem(
    listing.manifest.id,
    listing.issuedAt,
    listing.expiresAt,
    trustedSigners,
    revocations,
    now,
  );
}

/**
 * The checks a signed listing of any kind shares once its signature holds: at most
 * `LISTING_MAX_DAYS` long, inside its dates with a day's grace either side, and not ended by a
 * revocation of its id issued at or after it. Plugins and forms are one namespace of ids.
 */
export function termProblem(
  id: string,
  issuedAt: string,
  expiresAt: string,
  trustedSigners: readonly string[],
  revocations: readonly SignedRevocation[],
  now: number,
): 'not_yet' | 'expired' | 'too_long' | 'revoked' | null {
  const issued = Date.parse(issuedAt);
  const expires = Date.parse(expiresAt);
  if (expires <= issued || expires - issued > LISTING_MAX_DAYS * DAY) return 'too_long';
  // A day's grace either side, for a phone whose clock is a little wrong.
  if (issued > now + DAY) return 'not_yet';
  if (expires < now - DAY) return 'expired';
  const revoked = revocations.some(
    (revocation) =>
      revocation.statement?.plugin === id &&
      Date.parse(revocation.statement.revokedAt) >= issued &&
      revocationValid(revocation, trustedSigners),
  );
  return revoked ? 'revoked' : null;
}

/**
 * **The index** (App Store 4.7 asks for one; PLAN M22-1): the plugins the catalogue lists, as this
 * phone holds it. One listing per plugin, the newest believed one, so a provider's update replaces
 * the version it updates; a plugin whose every listing is refused is not in it.
 */
export function catalogueIndex(
  listings: readonly SignedListing[],
  trustedSigners: readonly string[],
  revocations: readonly SignedRevocation[],
  now: number = Date.now(),
): ReadonlyMap<string, SignedListing> {
  const index = new Map<string, SignedListing>();
  for (const signed of listings) {
    if (listingProblem(signed, trustedSigners, revocations, now) !== null) continue;
    const id = signed.listing.manifest.id;
    const held = index.get(id);
    if (
      held === undefined ||
      Date.parse(signed.listing.issuedAt) > Date.parse(held.listing.issuedAt)
    )
      index.set(id, signed);
  }
  return index;
}

/** Where a plugin someone chose stands in the catalogue: listed now, or ended and why. */
export type Standing = 'listed' | 'revoked' | 'lapsed';

/**
 * **The index with what ended**, the rule TApp's Settings → Plugins draws by (`listedPlugins`) and
 * the clinic's companion draws its listing cards by (PLAN M21-4): every plugin with a believed
 * listing, the newest; and every plugin `chosen` says was chosen (turned on by a patient, added by
 * a clinic) whose every listing has ended, shown with the newest of them as `revoked` when a
 * revocation ended it and `lapsed` otherwise. **A listing whose shape, signer or signature fails
 * is in neither**: nothing is said about a plugin on the strength of a statement nobody trusted.
 */
export function catalogueStandings(
  listings: readonly SignedListing[],
  trustedSigners: readonly string[],
  revocations: readonly SignedRevocation[],
  now: number,
  chosen: (id: string) => boolean,
): { readonly signed: SignedListing; readonly standing: Standing }[] {
  const index = catalogueIndex(listings, trustedSigners, revocations, now);
  const out: { signed: SignedListing; standing: Standing }[] = [...index.values()].map(
    (signed) => ({ signed, standing: 'listed' }),
  );
  const ended = new Map<string, { signed: SignedListing; problem: ListingProblem }>();
  for (const signed of listings) {
    const problem = listingProblem(signed, trustedSigners, revocations, now);
    if (problem === null || problem === 'shape' || problem === 'signer' || problem === 'signature')
      continue;
    const id = signed.listing.manifest.id;
    if (index.has(id) || !chosen(id)) continue;
    const held = ended.get(id);
    if (
      held === undefined ||
      Date.parse(signed.listing.issuedAt) > Date.parse(held.signed.listing.issuedAt)
    )
      ended.set(id, { signed, problem });
  }
  for (const { signed, problem } of ended.values())
    out.push({ signed, standing: problem === 'revoked' ? 'revoked' : 'lapsed' });
  return out;
}

/** The manifest a believed listing lets the host run. */
export function manifestOf(signed: SignedListing): PluginManifest {
  return signed.listing.manifest;
}

/** A listing as a link or a long code: `LISTING_LINK_PREFIX` and base64url JSON, unpadded. */
export function encodeListingLink(signed: SignedListing): string {
  const json = JSON.stringify({
    listing: signed.listing,
    signer: signed.signer,
    signature: signed.signature,
  });
  return (
    LISTING_LINK_PREFIX +
    toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  );
}

/**
 * The listing in a scanned, tapped or typed text, or `null` for anything else. Whitespace is
 * ignored and the prefix is matched without regard to case, as an invite's is. The listing is not
 * yet believed: `listingProblem` decides that.
 */
export function decodeListingLink(input: string): SignedListing | null {
  const trimmed = input.replace(/\s+/g, '');
  if (trimmed.slice(0, LISTING_LINK_PREFIX.length).toLowerCase() !== LISTING_LINK_PREFIX)
    return null;
  try {
    const padded = trimmed.slice(LISTING_LINK_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    const bytes = fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    return signedListingOf(value);
  } catch {
    return null;
  }
}

/** A value read off the wire or from storage as a signed listing, or `null` when it is not one. */
export function signedListingOf(value: unknown): SignedListing | null {
  if (typeof value !== 'object' || value === null) return null;
  const { listing, signer, signature } = value as Record<string, unknown>;
  const parsed = listingSchema.safeParse(listing);
  if (!parsed.success || typeof signer !== 'string' || typeof signature !== 'string') return null;
  return { listing: parsed.data, signer, signature };
}

/** A value read off the wire or from storage as a signed revocation, or `null`. */
export function signedRevocationOf(value: unknown): SignedRevocation | null {
  if (typeof value !== 'object' || value === null) return null;
  const { statement, signer, signature } = value as Record<string, unknown>;
  if (typeof statement !== 'object' || statement === null) return null;
  const { version, claim, plugin, revokedAt } = statement as Record<string, unknown>;
  if (
    version !== 1 ||
    claim !== 'revoked' ||
    typeof plugin !== 'string' ||
    typeof revokedAt !== 'string' ||
    typeof signer !== 'string' ||
    typeof signature !== 'string'
  ) {
    return null;
  }
  return { statement: { version, claim, plugin, revokedAt }, signer, signature };
}
