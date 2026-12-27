import { type PayKind, type PayOpen, type PayRequest, type PayRequestDraft, type PayStatus, type PayStatusBody } from './deps.js';
import { type SignedBridgeEntry } from './bridge-directory.js';
import { type SignedClinicEntry } from './clinic.js';
import type { SyncEntry } from './messages.js';
import type { RowView } from './deps.js';
/**
 * The `pay:` class on the wire (ADR-28 §11, PLAN M31-4): building a pay row, the checks a phone
 * makes before it keeps one, and who may be sent which.
 *
 * **What a phone refuses.** A `pay:request` whose two signatures are not the actor's and the
 * payee's over its bytes. A `pay:open` not signed by the request's `payerKey`. A `pay:status` not
 * signed by the bridge the request was sent to. And any pay row whose columns (id, device, time)
 * are not the ones its payload's signature covers, so a signed body cannot be moved to another row.
 *
 * **Where they travel: to the request's parties only** (`relay: 'request_parties'`). The actor
 * sends her `pay:request` to the payee and to the payer it names. The bridge deposits each
 * `pay:status` to her alone, and **only her phone forwards it**, whole, with the bridge's signed
 * directory entry beside it, to the same two. A `pay:open` goes from the payer's app to the bridge
 * and to no peer. Nothing else in the class is forwarded by a phone that did not write it, and no
 * third peer is ever a recipient.
 *
 * Bytes are `@cosys/record/pay`'s (`cosys-pay/row/v1`); keys Ed25519 hex; signatures base64.
 */
/** A pay row as read: which kind, and its parsed payload. */
export type PayRowRead = 
/** A request, co-signed or still her draft (`isCoSigned`). */
{
    readonly kind: 'pay:request';
    readonly request: PayRequestDraft;
} | {
    readonly kind: 'pay:open';
    readonly open: PayOpen;
} | {
    readonly kind: 'pay:status';
    readonly status: PayStatus;
};
/** Why a pay row was refused. */
export type PayRowRefusal = 'not_pay' | 'shape'
/** The row's id, device or time is not what its signature covers. */
 | 'header' | 'signature'
/** An open or a status for another request than the one it was checked against. */
 | 'other_request'
/** A status from a bridge the request was not sent to. */
 | 'not_its_bridge'
/** A request whose actor is its payee (call 6; ADR-28 §3 as amended, item 3). */
 | 'own_request'
/** A payee no listing the pinned directory keys signed shows, or whose listing has ended (M31-7). */
 | 'unlisted';
/** A pay row from its signed payload; its columns are the ones the signature covers. */
export declare function payRow(read: PayRowRead, recordedAt: string): SyncEntry;
/** Reads a pay row's payload and holds its columns to it. Checks no signature. */
export declare function readPayRow(row: Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>): PayRowRead | {
    readonly refused: PayRowRefusal;
};
type Row = Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>;
/** A `pay:request` row, kept only when the actor and the payee both signed it. */
export declare function verifyPayRequest(row: Row): {
    readonly request: PayRequest;
} | {
    readonly refused: PayRowRefusal;
};
/**
 * The payee's co-signature on her draft (ADR-28 §3 as amended 2026-11-06, item 5; ADR-20 §4): the
 * acting person signs the bytes she signed, and the payee signs those bytes with the person's role,
 * name and key. Every signature of hers stays. The one way a co-signed request is made, for a
 * clinic's desk, a SOMA business or a business's own desk app.
 */
export declare function cosignPayRequest(draft: PayRequestDraft, payee: {
    readonly secret: Uint8Array;
    readonly cosigner: {
        readonly role: string;
        readonly name: string;
        readonly secret: Uint8Array;
    };
}): PayRequest;
/**
 * **A payer's check of the payee** (ADR-28 §3 as amended 2026-11-06; PLAN M31-7; the mechanized
 * model's finding F9): a co-signed request is believed by the one who pays only beside the
 * payee's listing, an entry the pinned directory keys signed, within its dates, not ended, naming
 * the request's `payee.org`. The rails offered are the listing's, never the request's or the
 * sender's. So a request co-signed by a second key the actor holds is refused, however well both
 * signatures verify: that key is listed nowhere.
 */
export declare function verifyPayRequestFrom(row: Row, listing: SignedClinicEntry, trusted: readonly string[], options?: {
    readonly now?: number;
    readonly ended?: ReadonlySet<string>;
}): {
    readonly request: PayRequest;
    readonly rails: readonly string[];
} | {
    readonly refused: PayRowRefusal;
};
/**
 * Her draft, as the payee reads it before co-signing (PLAN M31-5): kept only when the actor's own
 * signature verifies and no payee signature is claimed yet.
 */
export declare function verifyPayDraft(row: Row): {
    readonly draft: PayRequestDraft;
} | {
    readonly refused: PayRowRefusal;
};
/** A `pay:open` row, kept only when the request's `payerKey` signed it. */
export declare function verifyPayOpen(row: Row, request: PayRequest): {
    readonly open: PayOpen;
} | {
    readonly refused: PayRowRefusal;
};
/** A `pay:status` row, kept only when the bridge the request was sent to signed it. */
export declare function verifyPayStatus(row: Row, request: PayRequest, sentTo: string): {
    readonly status: PayStatus;
} | {
    readonly refused: PayRowRefusal;
};
/** The bridge signs a status with its key; the body names that key as `bridge`. */
export declare function signPayStatus(body: Omit<PayStatusBody, 'bridge'>, bridgeSeed: Uint8Array): PayStatus;
/** Who wrote a pay row, in the request's terms. */
export type PayWriter = 'actor' | 'payee' | 'payer' | 'bridge';
/**
 * The peers a pay row may be sent to by the one who holds it (the module note). Keys only: the
 * bridge is reached by the request's own route, not as a peer.
 */
export declare function payRecipients(kind: PayKind, request: PayRequest, from: PayWriter): readonly string[];
/** Whether `holder` may send this pay row to `to`. Everything not named here is refused. */
export declare function mayForwardPay(kind: PayKind, request: PayRequest, holder: PayWriter, to: string): boolean;
/**
 * Her phone's forward of a status about her own request: the row whole, and the bridge's signed
 * directory entry beside it, to each party. Null when the entry is not the status's bridge's, or
 * the status is not about her request.
 */
export declare function forwardPayStatus(row: Row, request: PayRequest, entry: SignedBridgeEntry): {
    readonly to: readonly string[];
    readonly row: Row;
    readonly companion: SignedBridgeEntry;
} | null;
/**
 * The pay rows her phone may send a peer, around the view that peer's share produces (the route
 * beside the grant, as `labForwardRoute` and `clinicReplyRoute` are). A pay row goes to `peer`
 * only when the module note says it may: her draft to the payee alone; her co-signed request to
 * the payee and the payer; a status about her request, from the bridge it went to, to the same
 * two with that bridge's signed entry beside it. Every other pay row, and every row for a request
 * this phone does not hold, goes nowhere. Every row that is not a pay row is the inner view's.
 */
export declare function payRoute(peer: string, inner: RowView | null, options: {
    /** Her requests by id, as she drafted or as they came back co-signed. */
    readonly requests: ReadonlyMap<string, PayRequestDraft>;
    /** The bridge each request was sent to, with its signed directory entry. */
    readonly sentTo: ReadonlyMap<string, SignedBridgeEntry>;
}): RowView | null;
/**
 * A `pay:status` checked against the bridge's operator-signed directory entry (ADR-28 call 18):
 * the entry verifies against the directory keys the app trusts, lists `pay:status` and the `r2p`
 * protocol, and names the key that signed the status.
 */
export declare function verifyPayStatusFrom(row: Row, request: PayRequest, entry: SignedBridgeEntry, trustedSigners: readonly string[], now?: number): {
    readonly status: PayStatus;
} | {
    readonly refused: PayRowRefusal;
};
/**
 * Whether her request carries her signature with her key for the payment relationship (ADR-28
 * call 16): what the payer's app checks, against the key it paired with, before it shows a card.
 */
export declare function signedByRelationship(request: PayRequestDraft, actorRelationshipKey: string): boolean;
export {};
