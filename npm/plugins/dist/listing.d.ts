import { z } from 'zod';
import { type PluginManifest } from './manifest.js';
/** How long a listing may be valid, at most; a longer one is refused whoever signed it. */
export declare const LISTING_MAX_DAYS = 400;
/** The context line a listing's signature is over, before the listing. */
export declare const LISTING_CONTEXT = "tapp-plugin-listing/v1";
/** The context line a revocation's signature is over, before the statement. */
export declare const REVOKED_CONTEXT = "tapp-plugin-listing/revoked/v1";
/** The link a provider hands out: `tapp://plugin/1/` and the signed listing as base64url JSON. */
export declare const LISTING_LINK_PREFIX = "tapp://plugin/1/";
/**
 * The App Store's age bands (4.7.5; ADR-21 call 9, founder 2026-11-27), youngest first. A listing
 * carries one, and the phone turns on only a plugin at or below the app's own band.
 */
export declare const AGE_BANDS: readonly ["4+", "9+", "12+", "17+"];
export type AgeBand = (typeof AGE_BANDS)[number];
/** A plugin's listing: the manifest, who provides it and on what approval, what it does, its dates. */
export interface PluginListing {
    version: 1;
    manifest: PluginManifest;
    provider: {
        name: string;
        approval: string;
    };
    name: {
        en: string;
        ne: string;
    };
    summary: {
        en: string;
        ne: string;
    };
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
export declare const listingSchema: z.ZodType<PluginListing>;
/**
 * Why a believed listing may not be turned on in an app of `appBand`, or `null` (App Store 4.7.5;
 * ADR-21 call 9). `above`: its band is older than the app's. `unrated`: it carries none, as a
 * listing signed before 2026-11-27 does, so the app cannot say it is within its band.
 */
export declare function ageGateProblem(listing: Pick<PluginListing, 'ageRating'>, appBand: AgeBand): 'above' | 'unrated' | null;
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
/**
 * A value as canonical JSON: object keys sorted, nothing else changed. A listing is parsed and
 * re-written as it passes between phones, so sorted keys are what make its bytes the same on
 * every phone whatever order a writer used. `server/listing.mjs` does the same, and so does a
 * form's listing (`@cosys/forms`).
 */
export declare function canonical(value: unknown): string;
/** The bytes the operator signs: the context line, then the listing as canonical JSON. */
export declare function listingBytes(listing: PluginListing): Uint8Array;
/** The bytes a revocation's signature covers: the context line and its fields in a fixed order. */
export declare function revocationBytes(statement: Revocation): Uint8Array;
/** A listing's name on the wire and in storage: the SHA-256 of its signed bytes, hex. */
export declare function listingDigest(signed: SignedListing): string;
/** Why a listing is not believed, or `null` when it is. */
export type ListingProblem = 'shape' | 'signer' | 'signature' | 'not_yet' | 'expired' | 'too_long' | 'revoked';
/** Whether `signature` over `bytes` is one of `trustedSigners`': the signer, then the signature. */
export declare function signedBy(signature: unknown, bytes: () => Uint8Array, signer: unknown, trustedSigners: readonly string[]): 'signer' | 'signature' | null;
/** Whether a revocation is the operator's, so that it may end a listing. */
export declare function revocationValid(signed: SignedRevocation, trustedSigners: readonly string[]): boolean;
/**
 * Checks a listing against the keys the app trusts, the revocations it holds and the clock,
 * offline. A plugin is shown, fetched or run only while this says `null`; a revocation that does
 * not verify is ignored, as a listing that does not verify is.
 */
export declare function listingProblem(signed: SignedListing, trustedSigners: readonly string[], revocations: readonly SignedRevocation[], now?: number): ListingProblem | null;
/**
 * The checks a signed listing of any kind shares once its signature holds: at most
 * `LISTING_MAX_DAYS` long, inside its dates with a day's grace either side, and not ended by a
 * revocation of its id issued at or after it. Plugins and forms are one namespace of ids.
 */
export declare function termProblem(id: string, issuedAt: string, expiresAt: string, trustedSigners: readonly string[], revocations: readonly SignedRevocation[], now: number): 'not_yet' | 'expired' | 'too_long' | 'revoked' | null;
/**
 * **The index** (App Store 4.7 asks for one; PLAN M22-1): the plugins the catalogue lists, as this
 * phone holds it. One listing per plugin, the newest believed one, so a provider's update replaces
 * the version it updates; a plugin whose every listing is refused is not in it.
 */
export declare function catalogueIndex(listings: readonly SignedListing[], trustedSigners: readonly string[], revocations: readonly SignedRevocation[], now?: number): ReadonlyMap<string, SignedListing>;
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
export declare function catalogueStandings(listings: readonly SignedListing[], trustedSigners: readonly string[], revocations: readonly SignedRevocation[], now: number, chosen: (id: string) => boolean): {
    readonly signed: SignedListing;
    readonly standing: Standing;
}[];
/** The manifest a believed listing lets the host run. */
export declare function manifestOf(signed: SignedListing): PluginManifest;
/** A listing as a link or a long code: `LISTING_LINK_PREFIX` and base64url JSON, unpadded. */
export declare function encodeListingLink(signed: SignedListing): string;
/**
 * The listing in a scanned, tapped or typed text, or `null` for anything else. Whitespace is
 * ignored and the prefix is matched without regard to case, as an invite's is. The listing is not
 * yet believed: `listingProblem` decides that.
 */
export declare function decodeListingLink(input: string): SignedListing | null;
/** A value read off the wire or from storage as a signed listing, or `null` when it is not one. */
export declare function signedListingOf(value: unknown): SignedListing | null;
/** A value read off the wire or from storage as a signed revocation, or `null`. */
export declare function signedRevocationOf(value: unknown): SignedRevocation | null;
