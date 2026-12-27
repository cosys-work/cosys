import {
  blankRowFields,
  bytesToHex,
  cosignMessage,
  ed25519,
  fromBase64,
  hexToBytes,
  isCoSigned,
  isPayKind,
  openMessage,
  payRequestDraftSchema,
  payOpenSchema,
  payRequestSchema,
  payStatusSchema,
  requestMessage,
  statusMessage,
  toBase64,
  type PayKind,
  type PayOpen,
  type PayRequest,
  type PayRequestDraft,
  type PayStatus,
  type PayStatusBody,
} from './deps.ts';
import { bridgeEntryProblem, type SignedBridgeEntry } from './bridge-directory.ts';
import { clinicEntryProblem, payRailsOf, type SignedClinicEntry } from './clinic.ts';
import type { SyncEntry } from './messages.ts';
import type { RowView } from './deps.ts';
import { environment } from './environment.ts';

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
  | { readonly kind: 'pay:request'; readonly request: PayRequestDraft }
  | { readonly kind: 'pay:open'; readonly open: PayOpen }
  | { readonly kind: 'pay:status'; readonly status: PayStatus };

/** Why a pay row was refused. */
export type PayRowRefusal =
  | 'not_pay'
  | 'shape'
  /** The row's id, device or time is not what its signature covers. */
  | 'header'
  | 'signature'
  /** An open or a status for another request than the one it was checked against. */
  | 'other_request'
  /** A status from a bridge the request was not sent to. */
  | 'not_its_bridge'
  /** A request whose actor is its payee (call 6; ADR-28 §3 as amended, item 3). */
  | 'own_request'
  /** A payee no listing the pinned directory keys signed shows, or whose listing has ended (M31-7). */
  | 'unlisted';

/** The columns every pay row has beyond its header: nothing unsigned acts on a record. */
const FIXED = () =>
  ({
    source: 'system',
    supersedesId: null,
    targetId: null,
    ...blankRowFields(),
  }) as const;

function headerOf(read: PayRowRead): {
  readonly id: string;
  readonly deviceId: string;
  readonly occurredAt: string;
} {
  switch (read.kind) {
    case 'pay:request':
      return {
        id: read.request.requestId,
        deviceId: read.request.deviceId,
        occurredAt: read.request.createdAt,
      };
    case 'pay:open':
      return { id: read.open.id, deviceId: read.open.deviceId, occurredAt: read.open.at };
    case 'pay:status':
      return { id: read.status.id, deviceId: read.status.deviceId, occurredAt: read.status.at };
  }
}

/** A pay row from its signed payload; its columns are the ones the signature covers. */
export function payRow(read: PayRowRead, recordedAt: string): SyncEntry {
  const payload =
    read.kind === 'pay:request' ? read.request : read.kind === 'pay:open' ? read.open : read.status;
  return {
    ...headerOf(read),
    kind: read.kind,
    recordedAt,
    ...FIXED(),
    payload: JSON.stringify(payload),
  } as SyncEntry;
}

/** Reads a pay row's payload and holds its columns to it. Checks no signature. */
export function readPayRow(
  row: Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>,
): PayRowRead | { readonly refused: PayRowRefusal } {
  if (!isPayKind(row.kind)) return { refused: 'not_pay' };
  let json: unknown;
  try {
    json = JSON.parse(row.payload);
  } catch {
    return { refused: 'shape' };
  }
  const read = parse(row.kind, json);
  if (read === null) return { refused: 'shape' };
  const header = headerOf(read);
  if (
    header.id !== row.id ||
    header.deviceId !== row.deviceId ||
    header.occurredAt !== row.occurredAt
  )
    return { refused: 'header' };
  return read;
}

function parse(kind: PayKind, json: unknown): PayRowRead | null {
  switch (kind) {
    case 'pay:request': {
      const parsed = payRequestDraftSchema.safeParse(json);
      return parsed.success ? { kind, request: parsed.data } : null;
    }
    case 'pay:open': {
      const parsed = payOpenSchema.safeParse(json);
      return parsed.success ? { kind, open: parsed.data } : null;
    }
    case 'pay:status': {
      const parsed = payStatusSchema.safeParse(json);
      return parsed.success ? { kind, status: parsed.data } : null;
    }
  }
}

function verifies(signature: string, message: Uint8Array, key: string): boolean {
  try {
    return ed25519.verify(fromBase64(signature), message, hexToBytes(key));
  } catch {
    return false;
  }
}

type Row = Pick<SyncEntry, 'id' | 'kind' | 'deviceId' | 'occurredAt' | 'payload'>;

/** A `pay:request` row, kept only when the actor and the payee both signed it. */
export function verifyPayRequest(
  row: Row,
): { readonly request: PayRequest } | { readonly refused: PayRowRefusal } {
  const read = readPayRow(row);
  if ('refused' in read) return read;
  if (read.kind !== 'pay:request') return { refused: 'not_pay' };
  const request = read.request;
  if (!isCoSigned(request)) return { refused: 'signature' };
  // A business never starts a request (call 6): the one who asks is never the one paid, whatever
  // second key she signs with (ADR-28 §3 as amended 2026-11-06, item 3).
  if (request.actor === request.payee.org) return { refused: 'own_request' };
  const message = requestMessage(request);
  const { cosigner } = request.signatures;
  // Her signature; the co-signing person's over the same bytes; and the payee's over those bytes
  // with the person named (ADR-28 §3 as amended, item 5), so the organisation vouches for who acted.
  if (
    !verifies(request.signatures.actor, message, request.actor) ||
    !verifies(cosigner.signature, message, cosigner.key) ||
    !verifies(request.signatures.payee, cosignMessage(request, cosigner), request.payee.org)
  )
    return { refused: 'signature' };
  return { request: payRequestSchema.parse(request) };
}

/**
 * The payee's co-signature on her draft (ADR-28 §3 as amended 2026-11-06, item 5; ADR-20 §4): the
 * acting person signs the bytes she signed, and the payee signs those bytes with the person's role,
 * name and key. Every signature of hers stays. The one way a co-signed request is made, for a
 * clinic's desk, a SOMA business or a business's own desk app.
 */
export function cosignPayRequest(
  draft: PayRequestDraft,
  payee: {
    readonly secret: Uint8Array;
    readonly cosigner: {
      readonly role: string;
      readonly name: string;
      readonly secret: Uint8Array;
    };
  },
): PayRequest {
  const message = requestMessage(draft);
  const person = {
    role: payee.cosigner.role,
    name: payee.cosigner.name,
    key: bytesToHex(ed25519.getPublicKey(payee.cosigner.secret)),
  };
  return payRequestSchema.parse({
    ...draft,
    signatures: {
      ...draft.signatures,
      cosigner: { ...person, signature: toBase64(ed25519.sign(message, payee.cosigner.secret)) },
      payee: toBase64(ed25519.sign(cosignMessage(draft, person), payee.secret)),
    },
  });
}

/**
 * **A payer's check of the payee** (ADR-28 §3 as amended 2026-11-06; PLAN M31-7; the mechanized
 * model's finding F9): a co-signed request is believed by the one who pays only beside the
 * payee's listing, an entry the pinned directory keys signed, within its dates, not ended, naming
 * the request's `payee.org`. The rails offered are the listing's, never the request's or the
 * sender's. So a request co-signed by a second key the actor holds is refused, however well both
 * signatures verify: that key is listed nowhere.
 */
export function verifyPayRequestFrom(
  row: Row,
  listing: SignedClinicEntry,
  trusted: readonly string[],
  options: { readonly now?: number; readonly ended?: ReadonlySet<string> } = {},
):
  | { readonly request: PayRequest; readonly rails: readonly string[] }
  | { readonly refused: PayRowRefusal } {
  const checked = verifyPayRequest(row);
  if ('refused' in checked) return checked;
  const { request } = checked;
  if (
    clinicEntryProblem(listing, trusted, options.now ?? environment().now()) !== null ||
    listing.entry.clinicKey !== request.payee.org ||
    options.ended?.has(request.payee.org) === true
  )
    return { refused: 'unlisted' };
  return { request, rails: payRailsOf(listing.entry) };
}

/**
 * Her draft, as the payee reads it before co-signing (PLAN M31-5): kept only when the actor's own
 * signature verifies and no payee signature is claimed yet.
 */
export function verifyPayDraft(
  row: Row,
): { readonly draft: PayRequestDraft } | { readonly refused: PayRowRefusal } {
  const read = readPayRow(row);
  if ('refused' in read) return read;
  if (read.kind !== 'pay:request') return { refused: 'not_pay' };
  if (isCoSigned(read.request)) return { refused: 'shape' };
  if (!verifies(read.request.signatures.actor, requestMessage(read.request), read.request.actor))
    return { refused: 'signature' };
  return { draft: read.request };
}

/** A `pay:open` row, kept only when the request's `payerKey` signed it. */
export function verifyPayOpen(
  row: Row,
  request: PayRequest,
): { readonly open: PayOpen } | { readonly refused: PayRowRefusal } {
  const read = readPayRow(row);
  if ('refused' in read) return read;
  if (read.kind !== 'pay:open') return { refused: 'not_pay' };
  if (read.open.requestId !== request.requestId) return { refused: 'other_request' };
  if (
    request.payerKey === undefined ||
    !verifies(read.open.signature, openMessage(read.open), request.payerKey)
  )
    return { refused: 'signature' };
  return { open: read.open };
}

/** A `pay:status` row, kept only when the bridge the request was sent to signed it. */
export function verifyPayStatus(
  row: Row,
  request: PayRequest,
  sentTo: string,
): { readonly status: PayStatus } | { readonly refused: PayRowRefusal } {
  const read = readPayRow(row);
  if ('refused' in read) return read;
  if (read.kind !== 'pay:status') return { refused: 'not_pay' };
  if (read.status.requestId !== request.requestId) return { refused: 'other_request' };
  if (read.status.bridge !== sentTo) return { refused: 'not_its_bridge' };
  if (!verifies(read.status.signature, statusMessage(read.status), sentTo))
    return { refused: 'signature' };
  return { status: read.status };
}

/** The bridge signs a status with its key; the body names that key as `bridge`. */
export function signPayStatus(
  body: Omit<PayStatusBody, 'bridge'>,
  bridgeSeed: Uint8Array,
): PayStatus {
  const signed = { ...body, bridge: bytesToHex(ed25519.getPublicKey(bridgeSeed)) };
  return { ...signed, signature: toBase64(ed25519.sign(statusMessage(signed), bridgeSeed)) };
}

/** Who wrote a pay row, in the request's terms. */
export type PayWriter = 'actor' | 'payee' | 'payer' | 'bridge';

/**
 * The peers a pay row may be sent to by the one who holds it (the module note). Keys only: the
 * bridge is reached by the request's own route, not as a peer.
 */
export function payRecipients(
  kind: PayKind,
  request: PayRequest,
  from: PayWriter,
): readonly string[] {
  const parties =
    request.payerKey === undefined ? [request.payee.org] : [request.payee.org, request.payerKey];
  switch (kind) {
    case 'pay:request':
      return from === 'actor' ? parties : [];
    case 'pay:status':
      // Deposited to her by the bridge; only her phone passes it on.
      return from === 'actor' ? parties : [];
    case 'pay:open':
      return [];
  }
}

/** Whether `holder` may send this pay row to `to`. Everything not named here is refused. */
export function mayForwardPay(
  kind: PayKind,
  request: PayRequest,
  holder: PayWriter,
  to: string,
): boolean {
  return payRecipients(kind, request, holder).includes(to);
}

/**
 * Her phone's forward of a status about her own request: the row whole, and the bridge's signed
 * directory entry beside it, to each party. Null when the entry is not the status's bridge's, or
 * the status is not about her request.
 */
export function forwardPayStatus(
  row: Row,
  request: PayRequest,
  entry: SignedBridgeEntry,
): {
  readonly to: readonly string[];
  readonly row: Row;
  readonly companion: SignedBridgeEntry;
} | null {
  // Only a bridge whose operator-signed entry lists payment status speaks for one (call 18).
  if (!(entry.entry.kinds as readonly string[]).includes('pay:status')) return null;
  const checked = verifyPayStatus(row, request, entry.entry.bridgeKey);
  if ('refused' in checked) return null;
  return { to: payRecipients('pay:status', request, 'actor'), row, companion: entry };
}

/**
 * The pay rows her phone may send a peer, around the view that peer's share produces (the route
 * beside the grant, as `labForwardRoute` and `clinicReplyRoute` are). A pay row goes to `peer`
 * only when the module note says it may: her draft to the payee alone; her co-signed request to
 * the payee and the payer; a status about her request, from the bridge it went to, to the same
 * two with that bridge's signed entry beside it. Every other pay row, and every row for a request
 * this phone does not hold, goes nowhere. Every row that is not a pay row is the inner view's.
 */
export function payRoute(
  peer: string,
  inner: RowView | null,
  options: {
    /** Her requests by id, as she drafted or as they came back co-signed. */
    readonly requests: ReadonlyMap<string, PayRequestDraft>;
    /** The bridge each request was sent to, with its signed directory entry. */
    readonly sentTo: ReadonlyMap<string, SignedBridgeEntry>;
  },
): RowView | null {
  const companions = new Map<string, SignedBridgeEntry>();
  const allowed = (row: SyncEntry): boolean => {
    const read = readPayRow(row);
    if ('refused' in read) return false;
    if (read.kind === 'pay:open') return false;
    if (read.kind === 'pay:request') {
      const draft = verifyPayDraft(row);
      if ('draft' in draft) return draft.draft.payee.org === peer;
      const signed = verifyPayRequest(row);
      return 'request' in signed && mayForwardPay('pay:request', signed.request, 'actor', peer);
    }
    const request = options.requests.get(read.status.requestId);
    const entry = options.sentTo.get(read.status.requestId);
    if (request === undefined || entry === undefined || !isCoSigned(request)) return false;
    const forward = forwardPayStatus(row, payRequestSchema.parse(request), entry);
    if (forward === null || !forward.to.includes(peer)) return false;
    companions.set(row.id, entry);
    return true;
  };
  if (inner === null && options.requests.size === 0) return null;
  return {
    name: inner?.name ?? 'pay',
    attachments: inner?.attachments ?? false,
    project(row) {
      if (!isPayKind(row.kind)) return inner === null ? null : inner.project(row);
      return allowed(row) ? row : null;
    },
    rowAttachments(row) {
      if (isPayKind(row.kind)) return false;
      return inner?.rowAttachments?.(row);
    },
    companion(row) {
      return companions.get(row.id) ?? inner?.companion?.(row);
    },
  };
}

/**
 * A `pay:status` checked against the bridge's operator-signed directory entry (ADR-28 call 18):
 * the entry verifies against the directory keys the app trusts, lists `pay:status` and the `r2p`
 * protocol, and names the key that signed the status.
 */
export function verifyPayStatusFrom(
  row: Row,
  request: PayRequest,
  entry: SignedBridgeEntry,
  trustedSigners: readonly string[],
  now: number = environment().now(),
): { readonly status: PayStatus } | { readonly refused: PayRowRefusal } {
  if (bridgeEntryProblem(entry, trustedSigners, now) !== null) return { refused: 'not_its_bridge' };
  const listed = entry.entry.kinds as readonly string[];
  if (
    !listed.includes('pay:status') ||
    !(entry.entry.protocols as readonly string[]).includes('r2p')
  )
    return { refused: 'not_its_bridge' };
  return verifyPayStatus(row, request, entry.entry.bridgeKey);
}

/**
 * Whether her request carries her signature with her key for the payment relationship (ADR-28
 * call 16): what the payer's app checks, against the key it paired with, before it shows a card.
 */
export function signedByRelationship(
  request: PayRequestDraft,
  actorRelationshipKey: string,
): boolean {
  const signature = request.signatures.relationship;
  return (
    signature !== undefined && verifies(signature, requestMessage(request), actorRelationshipKey)
  );
}
