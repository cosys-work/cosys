import { z } from 'zod';
import { type ListingProblem, type SignedRevocation } from './listing.js';
export declare const SERVICE_LISTING_CONTEXT = "tapp-service-listing/v1";
export declare const SERVICE_LINK_PREFIX = "tapp://service/1/";
/** Where a service is given (ADR-21 §2 as amended 2026-11-04). */
export declare const SERVICE_PLACES: readonly ["home", "premises", "both"];
export declare const serviceSchema: z.ZodObject<{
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
}, z.core.$strict>;
export type Service = z.infer<typeof serviceSchema>;
export declare const serviceListingSchema: z.ZodObject<{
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
}, z.core.$strict>;
export type ServiceListing = z.infer<typeof serviceListingSchema>;
export interface SignedServiceListing {
    readonly listing: ServiceListing;
    readonly signer: string;
    readonly signature: string;
}
/** The bytes the operator signs: the context line, then the listing as canonical JSON. */
export declare function serviceListingBytes(listing: ServiceListing): Uint8Array;
/** Why a service listing is not believed, or `null` when it is. */
export declare function serviceListingProblem(signed: SignedServiceListing, trustedSigners: readonly string[], revocations: readonly SignedRevocation[], now?: number): ListingProblem | null;
/** A value read off the wire or from storage as a signed service listing, or `null`. */
export declare function signedServiceListingOf(value: unknown): SignedServiceListing | null;
/** The link a provider hands out: the prefix and the signed listing as base64url JSON. */
export declare function serviceListingLink(signed: SignedServiceListing): string;
/** A link read back, or `null`: what it holds is checked by `serviceListingProblem`, not here. */
export declare function readServiceListingLink(link: string): SignedServiceListing | null;
