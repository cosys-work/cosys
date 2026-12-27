import {
  bytesToHex,
  ed25519,
  fromBase64,
  hexToBytes,
  hkdfSha256,
  payQuoteSchema,
  payRequestDraftSchema,
  requestMessage,
  toBase64,
  type PayQuote,
  type PayRequest,
  type PayRequestDraft,
  type Purpose,
} from './deps.ts';
import { cosignPayRequest } from './pay-rows.ts';

/**
 * A business taking payment by request (ADR-28 §3, calls 6, 19 and 21): the one set of rules for
 * its quote and its co-signature, wherever it works from. The founder's calls of 2026-11-06: a
 * business co-signs from its own SOMA persona, and businesses will also have desk apps of their
 * own. Both read and write the same `quote` (`payQuoteSchema`), the same texts
 * (`@cosys/record/pay-text`), and co-sign by these rules, so a customer's request reads the same to
 * a persona and to a desk.
 *
 * SOMA's kernel (`pay.rs`) implements the same rules in Rust; `pay-business-vectors-v1.json`, which
 * this module writes, holds both to one request and one co-signature.
 *
 * - **The business's key** is its payee key: what a request names as `payee.org` and what co-signs
 *   it. A SOMA persona's is its pay identity (`payIdentitySecret`); a desk app keeps its own.
 * - **A request from a quote** is `social` and `cosys`, for a payer she paired with, signed by her
 *   pay identity and her key for the relationship (call 16).
 * - **A co-signature** is given only to a request that names this business, that it did not start
 *   (call 6), whose actor signed it, that is not co-signed yet, that matches one of its quotes, and
 *   that has not run out. Every signature of hers stays, and it names who co-signed (ADR-28 §3 item
 *   5): a persona, as `business` under its listed name; a desk app, the person at the desk.
 *
 * @module
 */

/** SOMA's pay salt: a persona's relationship keys and its pay identity are both under it. */
export const SOMA_PAY_SALT = 'cosys-public/pay/v1';

/** A SOMA persona's pay identity: the actor of its requests and the payee of its quotes. */
export function payIdentitySecret(seed: Uint8Array, salt: string = SOMA_PAY_SALT): Uint8Array {
  if (seed.length !== 32) throw new TypeError('a seed is 32 bytes');
  return hkdfSha256(seed, new TextEncoder().encode(salt), new TextEncoder().encode('identity'), 32);
}

/** The public key for a secret, lowercase hex. */
export const payKeyOf = (secret: Uint8Array): string => bytesToHex(ed25519.getPublicKey(secret));

const SOCIAL: readonly Purpose[] = ['goods', 'services', 'family_support', 'education', 'donation'];

/** Her request from a business's quote, signed by her pay identity and her relationship key. */
export function requestFromQuote(input: {
  readonly quote: PayQuote;
  readonly actorSecret: Uint8Array;
  readonly relationshipSecret: Uint8Array;
  readonly payerKey: string;
  readonly purpose: Purpose;
  readonly requestId: string;
  readonly deviceId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}): PayRequestDraft {
  const quote = payQuoteSchema.parse(input.quote);
  if (!SOCIAL.includes(input.purpose))
    throw new RangeError('a purpose a social request may ask for');
  const actor = payKeyOf(input.actorSecret);
  if (actor === quote.payee) throw new RangeError('a business never asks itself (call 6)');
  const body = {
    requestId: input.requestId,
    deviceId: input.deviceId,
    actor,
    modality: 'social' as const,
    mode: 'cosys' as const,
    payerKey: input.payerKey,
    payee: { org: quote.payee, account: quote.account },
    payerIn: 'nepal' as const,
    amount: quote.amount,
    purpose: input.purpose,
    reference: quote.reference,
    createdAt: input.createdAt,
    expiresAt: input.expiresAt,
  };
  const message = requestMessage(body);
  return payRequestDraftSchema.parse({
    ...body,
    signatures: {
      actor: toBase64(ed25519.sign(message, input.actorSecret)),
      relationship: toBase64(ed25519.sign(message, input.relationshipSecret)),
    },
  });
}

/** Why a business would not co-sign a request. */
export type CosignProblem =
  'unreadable' | 'not_ours' | 'own_request' | 'unsigned' | 'cosigned' | 'no_quote' | 'expired';

const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
  );
}

/** Every reason this business would not co-sign the request; empty when it would. */
export function cosignProblems(
  request: unknown,
  business: { readonly payee: string; readonly quotes: readonly PayQuote[]; readonly now: Date },
): CosignProblem[] {
  const parsed = payRequestDraftSchema.safeParse(request);
  if (!parsed.success) return ['unreadable'];
  const draft = parsed.data;
  const problems: CosignProblem[] = [];
  if (draft.payee.org !== business.payee) problems.push('not_ours');
  if (draft.actor === business.payee) problems.push('own_request');
  let signed = false;
  try {
    signed = ed25519.verify(
      fromBase64(draft.signatures.actor),
      requestMessage(draft),
      hexToBytes(draft.actor),
    );
  } catch {
    signed = false;
  }
  if (!signed) problems.push('unsigned');
  if (draft.signatures.payee !== undefined) problems.push('cosigned');
  const quoted = business.quotes.some(
    (quote) =>
      quote.reference === draft.reference &&
      same(quote.amount, draft.amount) &&
      same(quote.account, draft.payee.account),
  );
  if (!quoted) problems.push('no_quote');
  if (Date.parse(draft.expiresAt) <= business.now.getTime()) problems.push('expired');
  return problems;
}

/** The business's co-signature, every signature of hers kept; or why not. */
export function cosignAsBusiness(
  request: unknown,
  business: {
    readonly secret: Uint8Array;
    /** The name it is listed under: the co-signing person a business names is itself (item 5). */
    readonly name: string;
    readonly quotes: readonly PayQuote[];
    readonly now: Date;
  },
): { readonly request: PayRequest } | { readonly refused: readonly CosignProblem[] } {
  const payee = payKeyOf(business.secret);
  const problems = cosignProblems(request, { payee, quotes: business.quotes, now: business.now });
  if (problems.length > 0) return { refused: problems };
  return {
    request: cosignPayRequest(payRequestDraftSchema.parse(request), {
      secret: business.secret,
      cosigner: { role: 'business', name: business.name, secret: business.secret },
    }),
  };
}
