import { z } from 'zod';
import { type ListingProblem, type SignedRevocation } from './listing.js';
/**
 * **A desk release** (ADR-21 §7 as amended 2026-12-17; PLAN M62-4a): one build of the clinic's desk
 * app, as the directory key lists it. A clinic's desks change version only to a release its
 * administrator adopted (`adopt`, ADR-37 §11), and what the administrator adopts is one of these:
 * its digest is the adoption's `release`, its `product` and `release` the adoption's product and
 * version.
 *
 * It names, per platform, the installer's file, size and sha256, so a desk checks the file the
 * updater fetched against what was listed and adopted, whoever served it; and `schema`, the highest
 * clinic migration the build opens, so a clinic is never moved to a build that cannot open the data
 * it already has. Signed offline with the directory key, as every listing (`catalogue-cli.mjs
 * release`); ended by a revocation of its product as a plugin's listing is by its id
 * (`termProblem`: plugins, forms and desk releases are one namespace of ids).
 */
export declare const RELEASE_CONTEXT = "cosys-desk-release/v1";
export declare const RELEASE_LINK_PREFIX = "tapp://release/1/";
/** The desk app's product id: the one product a clinic adopts releases of today. */
export declare const DESK_PRODUCT = "cosys-care-desk";
/** The platforms a desk build is made for (ADR-20 §14: Windows first, Linux for development). */
export declare const DESK_PLATFORMS: readonly ["windows-x86_64", "linux-x86_64"];
export type DeskPlatform = (typeof DESK_PLATFORMS)[number];
declare const installerSchema: z.ZodObject<{
    file: z.ZodString;
    bytes: z.ZodInt;
    sha256: z.ZodString;
}, z.core.$strict>;
export type Installer = z.infer<typeof installerSchema>;
/** A desk release as the updater reads it; explicit so JSR can publish its type without inferring. */
export declare const deskReleaseSchema: z.ZodObject<{
    version: z.ZodLiteral<1>;
    product: z.ZodString;
    release: z.ZodString;
    schema: z.ZodInt;
    issuedAt: z.ZodString;
    expiresAt: z.ZodString;
    platforms: z.ZodRecord<z.ZodEnum<{
        [P in DeskPlatform]: P;
    }> & z.core.$partial, typeof installerSchema>;
}, z.core.$strict>;
export type DeskRelease = z.infer<typeof deskReleaseSchema>;
/** A release with the directory key's signature over it. */
export interface SignedRelease {
    readonly statement: DeskRelease;
    /** The directory key that signed it, hex. */
    readonly signer: string;
    /** Ed25519 over `releaseBytes(statement)`, hex. */
    readonly signature: string;
}
/** The bytes the directory key signs: the context line, then the release as canonical JSON. */
export declare function releaseBytes(statement: DeskRelease): Uint8Array;
/** A release's name: the SHA-256 of its signed bytes, hex. An adoption names a release by it. */
export declare function releaseDigest(signed: SignedRelease): string;
/**
 * Why a release is not believed, or `null` when it is: its shape, the directory key's signature,
 * its dates and the revocations held, offline. A release is adopted, fetched or installed only
 * while this says `null`.
 */
export declare function releaseProblem(signed: SignedRelease, trustedSigners: readonly string[], revocations: readonly SignedRevocation[], now: number): ListingProblem | null;
/** A value read off the wire or from storage as a signed release, or `null` when it is not one. */
export declare function signedReleaseOf(value: unknown): SignedRelease | null;
/** A release as a code to paste: `RELEASE_LINK_PREFIX` and base64url JSON, unpadded. */
export declare function encodeReleaseLink(signed: SignedRelease): string;
/** The release in a pasted text, or `null`. Not yet believed: `releaseProblem` decides that. */
export declare function decodeReleaseLink(input: string): SignedRelease | null;
/** Whether an installer's bytes are the ones a release lists for a platform. */
export declare function installerMatches(statement: DeskRelease, platform: DeskPlatform, bytes: Uint8Array): boolean;
export {};
