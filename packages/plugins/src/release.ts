/**
 * Signed listings of desk app releases: their schema, their links, and the checks a desk makes
 * before it trusts one (ADR-21 §7).
 *
 * @module
 */
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { sha256Hex } from '@cosys/crypto/hash';
import { z } from 'zod';

import {
  canonical,
  signedBy,
  termProblem,
  type ListingProblem,
  type SignedRevocation,
} from './listing.ts';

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

export const RELEASE_CONTEXT = 'cosys-desk-release/v1';
export const RELEASE_LINK_PREFIX = 'tapp://release/1/';

/** The desk app's product id: the one product a clinic adopts releases of today. */
export const DESK_PRODUCT = 'cosys-care-desk';

/** The platforms a desk build is made for (ADR-20 §14: Windows first, Linux for development). */
export const DESK_PLATFORMS = ['windows-x86_64', 'linux-x86_64'] as const;
export type DeskPlatform = (typeof DESK_PLATFORMS)[number];

const instant: z.ZodString = z.string().refine((text) => !Number.isNaN(Date.parse(text)), {
  message: 'not ISO 8601',
});

const installerSchema: z.ZodObject<
  { file: z.ZodString; bytes: z.ZodInt; sha256: z.ZodString },
  z.core.$strict
> = z.strictObject({
  /** The file's name in the release, as the updater fetches it. */
  file: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9._+-]+$/),
  bytes: z.int().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export type Installer = z.infer<typeof installerSchema>;

/** A desk release as the updater reads it; explicit so JSR can publish its type without inferring. */
export const deskReleaseSchema: z.ZodObject<
  {
    version: z.ZodLiteral<1>;
    product: z.ZodString;
    release: z.ZodString;
    schema: z.ZodInt;
    issuedAt: z.ZodString;
    expiresAt: z.ZodString;
    platforms: z.ZodRecord<
      z.ZodEnum<{ [P in DeskPlatform]: P }> & z.core.$partial,
      typeof installerSchema
    >;
  },
  z.core.$strict
> = z.strictObject({
  version: z.literal(1),
  product: z.string().regex(/^[a-z0-9-]{1,100}$/),
  /** The build's version, as the app reports it: `1.4.0`, `1.4.0-rc.1`. */
  release: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  /** The highest clinic migration this build opens. */
  schema: z.int().min(0),
  issuedAt: instant,
  expiresAt: instant,
  platforms: z
    .partialRecord(z.enum(DESK_PLATFORMS), installerSchema)
    .refine((platforms) => Object.keys(platforms).length > 0, { message: 'no platform' }),
});

export type DeskRelease = z.infer<typeof deskReleaseSchema>;

/** A release with the directory key's signature over it. */
export interface SignedRelease {
  readonly statement: DeskRelease;
  /** The directory key that signed it, hex. */
  readonly signer: string;
  /** Ed25519 over `releaseBytes(statement)`, hex. */
  readonly signature: string;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/** The bytes the directory key signs: the context line, then the release as canonical JSON. */
export function releaseBytes(statement: DeskRelease): Uint8Array {
  return utf8(`${RELEASE_CONTEXT}\n${canonical(statement)}`);
}

/** A release's name: the SHA-256 of its signed bytes, hex. An adoption names a release by it. */
export function releaseDigest(signed: SignedRelease): string {
  return sha256Hex(releaseBytes(signed.statement));
}

/**
 * Why a release is not believed, or `null` when it is: its shape, the directory key's signature,
 * its dates and the revocations held, offline. A release is adopted, fetched or installed only
 * while this says `null`.
 */
export function releaseProblem(
  signed: SignedRelease,
  trustedSigners: readonly string[],
  revocations: readonly SignedRevocation[],
  now: number,
): ListingProblem | null {
  if (typeof signed !== 'object' || signed === null) return 'shape';
  if (!deskReleaseSchema.safeParse(signed.statement).success) return 'shape';
  const { statement } = signed;
  const problem = signedBy(
    signed.signature,
    () => releaseBytes(statement),
    signed.signer,
    trustedSigners,
  );
  if (problem !== null) return problem;
  return termProblem(
    statement.product,
    statement.issuedAt,
    statement.expiresAt,
    trustedSigners,
    revocations,
    now,
  );
}

/** A value read off the wire or from storage as a signed release, or `null` when it is not one. */
export function signedReleaseOf(value: unknown): SignedRelease | null {
  if (typeof value !== 'object' || value === null) return null;
  const { statement, signer, signature } = value as Record<string, unknown>;
  const parsed = deskReleaseSchema.safeParse(statement);
  if (!parsed.success || typeof signer !== 'string' || typeof signature !== 'string') return null;
  return { statement: parsed.data, signer, signature };
}

/** A release as a code to paste: `RELEASE_LINK_PREFIX` and base64url JSON, unpadded. */
export function encodeReleaseLink(signed: SignedRelease): string {
  const json = JSON.stringify({
    statement: signed.statement,
    signer: signed.signer,
    signature: signed.signature,
  });
  return (
    RELEASE_LINK_PREFIX +
    toBase64(utf8(json)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  );
}

/** The release in a pasted text, or `null`. Not yet believed: `releaseProblem` decides that. */
export function decodeReleaseLink(input: string): SignedRelease | null {
  const trimmed = input.replace(/\s+/g, '');
  if (trimmed.slice(0, RELEASE_LINK_PREFIX.length).toLowerCase() !== RELEASE_LINK_PREFIX)
    return null;
  try {
    const padded = trimmed.slice(RELEASE_LINK_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    const bytes = fromBase64(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    return signedReleaseOf(value);
  } catch {
    return null;
  }
}

/** Whether an installer's bytes are the ones a release lists for a platform. */
export function installerMatches(
  statement: DeskRelease,
  platform: DeskPlatform,
  bytes: Uint8Array,
): boolean {
  const installer = statement.platforms[platform];
  return (
    installer !== undefined &&
    installer.bytes === bytes.length &&
    installer.sha256 === sha256Hex(bytes)
  );
}
