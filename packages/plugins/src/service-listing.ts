/**
 * A provider's service listing, signed by the catalogue's operator (ADR-21 §1 to §3 as amended
 * 2026-11-05; PLAN M45-0).
 *
 * The same discipline as a plugin's and a form's listing (`listing.ts`, `@cosys/forms/listing`), and
 * the same directory key: the provider, its services and prices, the area it serves, **at home or at
 * its premises**, and its hours. **The listing names where an order goes**: the provider's peer key,
 * `provider.key`, the one peer her `order` row travels to (`clinicReplyRoute` in `@tapp/record`).
 * A listing is data, so no release adds a provider (§1).
 *
 * It is self-authenticating and travels as the others do: a `tapp://service/1/…` link or code, then
 * phone to phone. Plugins, forms and services are one namespace of ids, so one revocation ends any.
 * The operator signs with `server/catalogue-cli.mjs sign-service`, which builds the same bytes.
 *
 * @module
 */
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { z } from 'zod';

import { canonical, signedBy, termProblem, type ListingProblem, type SignedRevocation } from './listing.ts';

export const SERVICE_LISTING_CONTEXT = 'tapp-service-listing/v1';
export const SERVICE_LINK_PREFIX = 'tapp://service/1/';
/** Where a service is given (ADR-21 §2 as amended 2026-11-04). */
export const SERVICE_PLACES = ['home', 'premises', 'both'] as const;

const HEX64 = /^[0-9a-f]{64}$/;
const line = (max: number) =>
  z
    .string()
    .max(max)
    .refine((text) => text.trim() !== '', { message: 'empty' });
const words = (max: number) => z.object({ en: line(max), ne: line(max) }).strict();
const instant = z.string().refine((text) => !Number.isNaN(Date.parse(text)), { message: 'not ISO 8601' });

export const serviceSchema: z.ZodObject<{
    id: z.ZodString;
    name: z.ZodObject<{
        en: z.ZodString;
        ne: z.ZodString;
    }, z.core.$strict>;
    place: z.ZodEnum<{
        home: "home";
        premises: "premises";
        both: "both";
    }>;
    pricePaisa: z.ZodNullable<z.ZodNumber>;
    tests: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strict> = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
    name: words(120),
    place: z.enum(SERVICE_PLACES),
    /** The price in paisa, or null where it is quoted per order. */
    pricePaisa: z.number().int().min(0).max(100_000_000_00).nullable(),
    /** A lab's tests, as it names them; her order picks from these. */
    tests: z.array(line(120)).max(60).optional(),
  })
  .strict();
export type Service = z.infer<typeof serviceSchema>;

export const serviceListingSchema: z.ZodObject<{
    version: z.ZodLiteral<1>;
    id: z.ZodString;
    provider: z.ZodObject<{
        key: z.ZodString;
        name: z.ZodString;
        registration: z.ZodString;
    }, z.core.$strict>;
    area: z.ZodObject<{
        en: z.ZodString;
        ne: z.ZodString;
    }, z.core.$strict>;
    hours: z.ZodObject<{
        en: z.ZodString;
        ne: z.ZodString;
    }, z.core.$strict>;
    services: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        name: z.ZodObject<{
            en: z.ZodString;
            ne: z.ZodString;
        }, z.core.$strict>;
        place: z.ZodEnum<{
            home: "home";
            premises: "premises";
            both: "both";
        }>;
        pricePaisa: z.ZodNullable<z.ZodNumber>;
        tests: z.ZodOptional<z.ZodArray<z.ZodString>>;
    }, z.core.$strict>>;
    issuedAt: z.ZodString;
    expiresAt: z.ZodString;
}, z.core.$strict> = z
  .object({
    version: z.literal(1),
    /** The listing's id, in the one namespace plugins and forms share. */
    id: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/),
    provider: z
      .object({
        /** The provider's peer key: where an order goes, and nowhere else. */
        key: z.string().regex(HEX64),
        name: line(120),
        /** Its registration as the operator checked it at install (ADR-20 §3 as amended). */
        registration: line(60),
      })
      .strict(),
    area: words(200),
    hours: words(200),
    services: z.array(serviceSchema).min(1).max(30),
    issuedAt: instant,
    expiresAt: instant,
  })
  .strict()
  .refine((listing) => new Set(listing.services.map((service) => service.id)).size === listing.services.length, { message: 'a service id repeats' });

export type ServiceListing = z.infer<typeof serviceListingSchema>;

export interface SignedServiceListing {
  readonly listing: ServiceListing;
  readonly signer: string;
  readonly signature: string;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

/** The bytes the operator signs: the context line, then the listing as canonical JSON. */
export function serviceListingBytes(listing: ServiceListing): Uint8Array {
  return utf8(`${SERVICE_LISTING_CONTEXT}\n${canonical(listing)}`);
}

/** Why a service listing is not believed, or `null` when it is. */
export function serviceListingProblem(
  signed: SignedServiceListing,
  trustedSigners: readonly string[],
  revocations: readonly SignedRevocation[],
  now: number = Date.now(),
): ListingProblem | null {
  if (typeof signed !== 'object' || signed === null) return 'shape';
  if (!serviceListingSchema.safeParse(signed.listing).success) return 'shape';
  const { listing } = signed;
  const problem = signedBy(signed.signature, () => serviceListingBytes(listing), signed.signer, trustedSigners);
  if (problem !== null) return problem;
  return termProblem(listing.id, listing.issuedAt, listing.expiresAt, trustedSigners, revocations, now);
}

/** A value read off the wire or from storage as a signed service listing, or `null`. */
export function signedServiceListingOf(value: unknown): SignedServiceListing | null {
  if (typeof value !== 'object' || value === null) return null;
  const { listing, signer, signature } = value as Record<string, unknown>;
  const parsed = serviceListingSchema.safeParse(listing);
  if (!parsed.success || typeof signer !== 'string' || typeof signature !== 'string') return null;
  return { listing: parsed.data, signer, signature };
}

/** The link a provider hands out: the prefix and the signed listing as base64url JSON. */
export function serviceListingLink(signed: SignedServiceListing): string {
  return `${SERVICE_LINK_PREFIX}${toBase64(utf8(JSON.stringify(signed))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

/** A link read back, or `null`: what it holds is checked by `serviceListingProblem`, not here. */
export function readServiceListingLink(link: string): SignedServiceListing | null {
  const trimmed = link.trim();
  if (!trimmed.toLowerCase().startsWith(SERVICE_LINK_PREFIX)) return null;
  try {
    const body = trimmed.slice(SERVICE_LINK_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    const padded = body + '='.repeat((4 - (body.length % 4)) % 4);
    return signedServiceListingOf(JSON.parse(new TextDecoder().decode(fromBase64(padded))));
  } catch {
    return null;
  }
}
