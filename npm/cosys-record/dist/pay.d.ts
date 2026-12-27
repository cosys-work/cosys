/**
 * The `pay:` class (ADR-28 §11, call 3): a payment request, the payer's choice of rail, and the
 * bridge's status, as signed rows of their own beside `clinic:` and `bridge:`.
 *
 * - **`pay:request`** is the actor's row: the patient's or the poster's. Its body is the request
 *   (ADR-28 §2, §3, §10), and it carries two signatures over the same bytes, hers and the payee's
 *   co-signature (ADR-20 §4 as amended: a clinic signs her `pay:request` and writes no row).
 * - **`pay:open`** is the payer's row: the rail he picked for one request, signed with his key for
 *   that payment relationship (ADR-28 §9, §10).
 * - **`pay:status`** is the bridge's row: `sent` with the rail's id and, on our own request-to-pay,
 *   the handle; then one ending. For payments it takes the place of `bridge:ack`.
 *
 * Every signature covers `signedRowMessage`'s bytes under the context **`cosys-pay/row/v1`**: the
 * row's id, kind, device id and time, then the body. So a pay row's signature can never be read as
 * a clinic's, a bridge's or another pay kind's, and each body is rebuilt from the parsed row rather
 * than read off the wire.
 *
 * **Where they travel: to the request's parties only** (`relay: 'request_parties'`), a third
 * answer in the kind registry beside "under a grant" and "to a paired clinic only". No grant,
 * view or retraction ever carries one; `@cosys/peer`'s `pay-rows.ts` says who may receive which.
 *
 * The class holds no health content: a purpose from a closed list, an amount, a reference of
 * letters, digits and hyphens. The health apps and SOMA both register it (`pay-kinds.ts`).
 *
 * The request's schema lived in `@cosys/bridge-r2p` until 2026-11-05 (PLAN M31-4) and moved here
 * because the apps build and read requests and no app imports a bridge (ADR-28 §8).
 *
 * @module
 */
import { z } from 'zod';
import { type SignedRowHeader } from './signed.js';
/** The pay class's modality name in the kind registry. */
export declare const PAY_MODALITY = "pay";
/** The kinds of pay row. */
export declare const PAY_KINDS: readonly ["pay:request", "pay:open", "pay:status"];
/** One of `PAY_KINDS`. */
export type PayKind = (typeof PAY_KINDS)[number];
/** Whether a kind is a pay kind. */
export declare function isPayKind(kind: string): kind is PayKind;
type PaySpec = {
    readonly travels: false;
    readonly relay: 'request_parties';
};
type PayFromAnotherSpec = PaySpec & {
    readonly authoredByAnother: true;
};
/**
 * The registry answers (ADR-28 §11). None travels under a grant; each goes to the request's
 * parties only. The request is the actor's own row; the open and the status are written by
 * another unit (the payer, the bridge) even where they sit beside her record.
 */
export declare const PAY_KIND_SPECS: {
    readonly 'pay:request': PaySpec;
    readonly 'pay:open': PayFromAnotherSpec;
    readonly 'pay:status': PayFromAnotherSpec;
};
/** The context line every pay row's signature opens with. */
export declare const PAY_ROW_CONTEXT = "cosys-pay/row/v1";
/** The bytes a pay row's signature covers: the row's header, then its body. */
export declare function payRowMessage(header: SignedRowHeader, body: unknown): Uint8Array;
/** The two modalities a deployment may serve, one each (ADR-28 §5; ADR-25 §1). */
export declare const MODALITIES: readonly ["health", "social"];
/** One of `MODALITIES`. */
export type Modality = (typeof MODALITIES)[number];
/** What a payment is for, from a closed list (ADR-28 §5). A rail's own words are configuration. */
export declare const PURPOSES: readonly ["health_service", "medicine", "goods", "services", "family_support", "education", "donation"];
/** One of `PURPOSES`. */
export type Purpose = (typeof PURPOSES)[number];
/** Which purposes each modality may ask for (ADR-28 §5, call 5). */
export declare const PURPOSES_BY_MODALITY: Readonly<Record<Modality, readonly Purpose[]>>;
/** How a rail reaches the payer (ADR-28 §9): itself, or by our own request-to-pay. */
export declare const RAIL_MODES: readonly ["native", "cosys"];
/** One of `RAIL_MODES`. */
export type RailMode = (typeof RAIL_MODES)[number];
/** Where the payer is, as the actor says when she names him. */
export declare const PAYER_PLACES: readonly ["abroad", "nepal"];
/** One of `PAYER_PLACES`. */
export type PayerPlace = (typeof PAYER_PLACES)[number];
/**
 * An address the rail resolves to an account. A VPA is at most 30 characters in NCHL's published
 * NPI tag specification; the rail's own limits are checked by its adapter.
 */
export declare const railAddressSchema: z.ZodDiscriminatedUnion<[
    z.ZodObject<{
        kind: z.ZodLiteral<'vpa'>;
        value: z.ZodString;
    }, z.core.$strict>,
    z.ZodObject<{
        kind: z.ZodLiteral<'email'>;
        value: z.ZodEmail;
    }, z.core.$strict>,
    z.ZodObject<{
        kind: z.ZodLiteral<'mobile'>;
        value: z.ZodString;
    }, z.core.$strict>
], 'kind'>;
/** A parsed `railAddressSchema`. */
export type RailAddress = z.infer<typeof railAddressSchema>;
/**
 * How a business or a clinic is paid by request (ADR-28 §3, §6): its own account on the rails and
 * the rails it accepts, by their configured labels, never a rail's name (R8).
 */
export declare const payAcceptSchema: z.ZodObject<{
    account: z.ZodDiscriminatedUnion<[
        z.ZodObject<{
            kind: z.ZodLiteral<'vpa'>;
            value: z.ZodString;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'email'>;
            value: z.ZodEmail;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'mobile'>;
            value: z.ZodString;
        }, z.core.$strict>
    ], 'kind'>;
    rails: z.ZodArray<z.ZodString>;
}, z.core.$strict>;
/** A parsed `payAcceptSchema`. */
export type PayAccept = z.infer<typeof payAcceptSchema>;
/**
 * A business's quote (ADR-28 §3, calls 6, 19 and 21): the terms a customer asks someone to pay,
 * and the terms the business co-signs her request against. One shape wherever the business works
 * from, its SOMA persona or its own desk app (founder, 2026-11-06), so a quote from either is
 * read by every app the same way. `payee` is the business's key: what the request names as
 * `payee.org` and what co-signs it.
 */
export declare const payQuoteSchema: z.ZodObject<{
    account: z.ZodDiscriminatedUnion<[
        z.ZodObject<{
            kind: z.ZodLiteral<'vpa'>;
            value: z.ZodString;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'email'>;
            value: z.ZodEmail;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'mobile'>;
            value: z.ZodString;
        }, z.core.$strict>
    ], 'kind'>;
    rails: z.ZodArray<z.ZodString>;
    payee: z.ZodString;
    amount: z.ZodObject<{
        minor: z.ZodNumber;
        currency: z.ZodEnum<{
            NPR: 'NPR';
            USD: 'USD';
        }>;
    }, z.core.$strict>;
    reference: z.ZodString;
}, z.core.$strict>;
/** A parsed `payQuoteSchema`. */
export type PayQuote = z.infer<typeof payQuoteSchema>;
/**
 * The person who co-signed for the payee (ADR-28 §3 as amended 2026-11-06, item 5; ADR-20 §4): the
 * acting person's role and name, and the key that person signed with. The person signs the bytes she
 * signed (`requestMessage`); the payee signs those bytes with this block (`cosignMessage`), so the
 * organisation vouches for who acted for it. A clinic's is the clinician's staff key and role; a
 * SOMA business's is its pay identity, as `business`.
 */
export declare const payCosignerSchema: z.ZodObject<{
    role: z.ZodString;
    name: z.ZodString;
    key: z.ZodString;
    signature: z.ZodString;
}, z.core.$strict>;
/** A parsed `payCosignerSchema`. */
export type PayCosigner = z.infer<typeof payCosignerSchema>;
/** The context line of the payee's co-signature. */
export declare const PAY_COSIGN_CONTEXT = "cosys-pay/cosign/v1";
/** A request as both parties sign it: every field but the signatures. */
export declare const payRequestBodySchema: z.ZodObject<{
    requestId: z.ZodString;
    deviceId: z.ZodString;
    actor: z.ZodString;
    modality: z.ZodEnum<{
        health: 'health';
        social: 'social';
    }>;
    mode: z.ZodEnum<{
        native: 'native';
        cosys: 'cosys';
    }>;
    payerKey: z.ZodOptional<z.ZodString>;
    payee: z.ZodObject<{
        org: z.ZodString;
        account: z.ZodDiscriminatedUnion<[
            z.ZodObject<{
                kind: z.ZodLiteral<'vpa'>;
                value: z.ZodString;
            }, z.core.$strict>,
            z.ZodObject<{
                kind: z.ZodLiteral<'email'>;
                value: z.ZodEmail;
            }, z.core.$strict>,
            z.ZodObject<{
                kind: z.ZodLiteral<'mobile'>;
                value: z.ZodString;
            }, z.core.$strict>
        ], 'kind'>;
    }, z.core.$strict>;
    payer: z.ZodOptional<z.ZodDiscriminatedUnion<[
        z.ZodObject<{
            kind: z.ZodLiteral<'vpa'>;
            value: z.ZodString;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'email'>;
            value: z.ZodEmail;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'mobile'>;
            value: z.ZodString;
        }, z.core.$strict>
    ], 'kind'>>;
    payerIn: z.ZodEnum<{
        abroad: 'abroad';
        nepal: 'nepal';
    }>;
    amount: z.ZodObject<{
        minor: z.ZodNumber;
        currency: z.ZodEnum<{
            NPR: 'NPR';
            USD: 'USD';
        }>;
    }, z.core.$strict>;
    purpose: z.ZodEnum<{
        health_service: 'health_service';
        medicine: 'medicine';
        goods: 'goods';
        services: 'services';
        family_support: 'family_support';
        education: 'education';
        donation: 'donation';
    }>;
    reference: z.ZodString;
    createdAt: z.ZodISODateTime;
    expiresAt: z.ZodISODateTime;
}, z.core.$strict>;
/** A parsed `payRequestBodySchema`. */
export type PayRequestBody = z.infer<typeof payRequestBodySchema>;
/** A payment request as the actor commits it and the payee co-signs it: a `pay:request` row's payload. */
export declare const payRequestSchema: z.ZodObject<{
    signatures: z.ZodObject<{
        actor: z.ZodString;
        payee: z.ZodString;
        cosigner: z.ZodObject<{
            role: z.ZodString;
            name: z.ZodString;
            key: z.ZodString;
            signature: z.ZodString;
        }, z.core.$strict>;
        relationship: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
    requestId: z.ZodString;
    deviceId: z.ZodString;
    actor: z.ZodString;
    modality: z.ZodEnum<{
        health: 'health';
        social: 'social';
    }>;
    mode: z.ZodEnum<{
        native: 'native';
        cosys: 'cosys';
    }>;
    payerKey: z.ZodOptional<z.ZodString>;
    payee: z.ZodObject<{
        org: z.ZodString;
        account: z.ZodDiscriminatedUnion<[
            z.ZodObject<{
                kind: z.ZodLiteral<'vpa'>;
                value: z.ZodString;
            }, z.core.$strict>,
            z.ZodObject<{
                kind: z.ZodLiteral<'email'>;
                value: z.ZodEmail;
            }, z.core.$strict>,
            z.ZodObject<{
                kind: z.ZodLiteral<'mobile'>;
                value: z.ZodString;
            }, z.core.$strict>
        ], 'kind'>;
    }, z.core.$strict>;
    payer: z.ZodOptional<z.ZodDiscriminatedUnion<[
        z.ZodObject<{
            kind: z.ZodLiteral<'vpa'>;
            value: z.ZodString;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'email'>;
            value: z.ZodEmail;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'mobile'>;
            value: z.ZodString;
        }, z.core.$strict>
    ], 'kind'>>;
    payerIn: z.ZodEnum<{
        abroad: 'abroad';
        nepal: 'nepal';
    }>;
    amount: z.ZodObject<{
        minor: z.ZodNumber;
        currency: z.ZodEnum<{
            NPR: 'NPR';
            USD: 'USD';
        }>;
    }, z.core.$strict>;
    purpose: z.ZodEnum<{
        health_service: 'health_service';
        medicine: 'medicine';
        goods: 'goods';
        services: 'services';
        family_support: 'family_support';
        education: 'education';
        donation: 'donation';
    }>;
    reference: z.ZodString;
    createdAt: z.ZodISODateTime;
    expiresAt: z.ZodISODateTime;
}, z.core.$strict>;
/** A parsed `payRequestSchema`. */
export type PayRequest = z.infer<typeof payRequestSchema>;
/**
 * Her request before the payee co-signs it (PLAN M31-5): the same row, the same bytes, with the
 * payee's signature not yet there. It goes to the payee alone, which checks it against the terms
 * it signed and co-signs or declines (ADR-20 §4 as amended); only a co-signed request goes to the
 * payer or the bridge. *Decided 2026-11-05 (ADR-28 §3), for review:* the draft is a
 * `pay:request` rather than a fourth kind, because the co-signature covers exactly the bytes she
 * signed and a second kind would be a second shape of one request.
 */
export declare const payRequestDraftSchema: z.ZodObject<{
    signatures: z.ZodObject<{
        actor: z.ZodString;
        payee: z.ZodOptional<z.ZodString>;
        cosigner: z.ZodOptional<z.ZodObject<{
            role: z.ZodString;
            name: z.ZodString;
            key: z.ZodString;
            signature: z.ZodString;
        }, z.core.$strict>>;
        relationship: z.ZodOptional<z.ZodString>;
    }, z.core.$strict>;
    requestId: z.ZodString;
    deviceId: z.ZodString;
    actor: z.ZodString;
    modality: z.ZodEnum<{
        health: 'health';
        social: 'social';
    }>;
    mode: z.ZodEnum<{
        native: 'native';
        cosys: 'cosys';
    }>;
    payerKey: z.ZodOptional<z.ZodString>;
    payee: z.ZodObject<{
        org: z.ZodString;
        account: z.ZodDiscriminatedUnion<[
            z.ZodObject<{
                kind: z.ZodLiteral<'vpa'>;
                value: z.ZodString;
            }, z.core.$strict>,
            z.ZodObject<{
                kind: z.ZodLiteral<'email'>;
                value: z.ZodEmail;
            }, z.core.$strict>,
            z.ZodObject<{
                kind: z.ZodLiteral<'mobile'>;
                value: z.ZodString;
            }, z.core.$strict>
        ], 'kind'>;
    }, z.core.$strict>;
    payer: z.ZodOptional<z.ZodDiscriminatedUnion<[
        z.ZodObject<{
            kind: z.ZodLiteral<'vpa'>;
            value: z.ZodString;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'email'>;
            value: z.ZodEmail;
        }, z.core.$strict>,
        z.ZodObject<{
            kind: z.ZodLiteral<'mobile'>;
            value: z.ZodString;
        }, z.core.$strict>
    ], 'kind'>>;
    payerIn: z.ZodEnum<{
        abroad: 'abroad';
        nepal: 'nepal';
    }>;
    amount: z.ZodObject<{
        minor: z.ZodNumber;
        currency: z.ZodEnum<{
            NPR: 'NPR';
            USD: 'USD';
        }>;
    }, z.core.$strict>;
    purpose: z.ZodEnum<{
        health_service: 'health_service';
        medicine: 'medicine';
        goods: 'goods';
        services: 'services';
        family_support: 'family_support';
        education: 'education';
        donation: 'donation';
    }>;
    reference: z.ZodString;
    createdAt: z.ZodISODateTime;
    expiresAt: z.ZodISODateTime;
}, z.core.$strict>;
/** A parsed `payRequestDraftSchema`. */
export type PayRequestDraft = z.infer<typeof payRequestDraftSchema>;
/** Whether a request carries the payee's co-signature, naming who acted, as well as hers. */
export declare function isCoSigned(request: PayRequestDraft): request is PayRequest;
/** The header of a request's row. */
export declare function requestRowHeader(request: PayRequestBody | PayRequestDraft | PayRequest): SignedRowHeader;
/** The bytes the actor's signature, her relationship key's and the co-signing person's cover. */
export declare function requestMessage(request: PayRequestBody | PayRequestDraft | PayRequest): Uint8Array;
/**
 * The bytes the payee's co-signature covers: its context, then the canonical JSON of the request's
 * own bytes as text and the co-signing person's role, name and key (ADR-28 §3 item 5). SOMA's
 * kernel builds the same bytes; `pay-row-vectors-v1.json` holds both to them.
 */
export declare function cosignMessage(request: PayRequestBody | PayRequestDraft | PayRequest, cosigner: Pick<PayCosigner, 'role' | 'name' | 'key'>): Uint8Array;
/** The payer's choice of rail for one request, as he signs it. */
export declare const payOpenBodySchema: z.ZodObject<{
    id: z.ZodString;
    requestId: z.ZodString;
    rail: z.ZodString;
    deviceId: z.ZodString;
    at: z.ZodISODateTime;
}, z.core.$strict>;
/** A parsed `payOpenBodySchema`. */
export type PayOpenBody = z.infer<typeof payOpenBodySchema>;
/** A `pay:open` row's payload: the body and his relationship key's signature. */
export declare const payOpenSchema: z.ZodObject<{
    id: z.ZodString;
    requestId: z.ZodString;
    rail: z.ZodString;
    deviceId: z.ZodString;
    at: z.ZodISODateTime;
    signature: z.ZodString;
}, z.core.$strict>;
/** A parsed `payOpenSchema`. */
export type PayOpen = z.infer<typeof payOpenSchema>;
/** The bytes the payer's signature on an open covers. */
export declare function openMessage(open: PayOpenBody | PayOpen): Uint8Array;
/** Every status a request can have (ADR-28 §4). */
export declare const PAY_STATUSES: readonly ["drafted", "sent", "paid", "declined", "expired", "failed", "cancelled"];
/** One of `PAY_STATUSES`. */
export type PayStatusValue = (typeof PAY_STATUSES)[number];
/** What a payer opens to pay on a `cosys` rail: a payment link or a QR payload. */
export declare const payHandleSchema: z.ZodObject<{
    kind: z.ZodEnum<{
        link: 'link';
        qr: 'qr';
    }>;
    value: z.ZodString;
}, z.core.$strict>;
/** A status as the bridge signs it. */
export declare const payStatusBodySchema: z.ZodObject<{
    id: z.ZodString;
    requestId: z.ZodString;
    bridge: z.ZodString;
    deviceId: z.ZodString;
    status: z.ZodEnum<{
        drafted: 'drafted';
        sent: 'sent';
        paid: 'paid';
        declined: 'declined';
        expired: 'expired';
        failed: 'failed';
        cancelled: 'cancelled';
    }>;
    rail: z.ZodOptional<z.ZodString>;
    railId: z.ZodOptional<z.ZodString>;
    railTxnId: z.ZodOptional<z.ZodString>;
    handle: z.ZodOptional<z.ZodObject<{
        kind: z.ZodEnum<{
            link: 'link';
            qr: 'qr';
        }>;
        value: z.ZodString;
    }, z.core.$strict>>;
    reason: z.ZodOptional<z.ZodString>;
    at: z.ZodISODateTime;
}, z.core.$strict>;
/** A parsed `payStatusBodySchema`. */
export type PayStatusBody = z.infer<typeof payStatusBodySchema>;
/** A `pay:status` row's payload: the body and the bridge key's signature. */
export declare const payStatusSchema: z.ZodObject<{
    id: z.ZodString;
    requestId: z.ZodString;
    bridge: z.ZodString;
    deviceId: z.ZodString;
    status: z.ZodEnum<{
        drafted: 'drafted';
        sent: 'sent';
        paid: 'paid';
        declined: 'declined';
        expired: 'expired';
        failed: 'failed';
        cancelled: 'cancelled';
    }>;
    rail: z.ZodOptional<z.ZodString>;
    railId: z.ZodOptional<z.ZodString>;
    railTxnId: z.ZodOptional<z.ZodString>;
    handle: z.ZodOptional<z.ZodObject<{
        kind: z.ZodEnum<{
            link: 'link';
            qr: 'qr';
        }>;
        value: z.ZodString;
    }, z.core.$strict>>;
    reason: z.ZodOptional<z.ZodString>;
    at: z.ZodISODateTime;
    signature: z.ZodString;
}, z.core.$strict>;
/** A parsed `payStatusSchema`. */
export type PayStatus = z.infer<typeof payStatusSchema>;
/** The bytes the bridge's signature on a status covers. */
export declare function statusMessage(status: PayStatusBody | PayStatus): Uint8Array;
export {};
