import { bytesToHex, ed25519, hexToBytes } from '../deps.ts';
import { foldInstalls, type InstallRow } from './installs.ts';

/**
 * **What a linked install asks the account for** (ADR-34 §4 and §7, call C3, answered 2026-11-20;
 * PLAN M54-5). A linked app never holds the account's secret (Q1), so an act that is the account's
 * to sign (a grant, a revocation, an erasure request) is asked for instead: a request the install
 * signs with its own key, which the sibling sync carries to the install that holds the account key.
 * That install signs the act with the account key **without asking her again**, for any install on
 * the account's list, and refuses one from an install it has retired. Providers and family then
 * receive an act the account key signed, as before, so nothing changes at their end.
 *
 * A request is read only by the account's own installs: it travels in a frame sealed between two
 * of them, and nothing else is sent one.
 *
 * **The receive rule** (design page §3.7): `decideRequest` gives the same answer for the same request
 * and the same list, whatever order requests arrive in and however often, and it answers nothing
 * before a request. Its one non-monotone step, refusing a retired install, is ordered by the retire
 * row, which only the key-holding install signs: so the install that decides has always seen the
 * row its decision turns on.
 */
const REQUEST_CONTEXT = 'cosys-account/request/v1\n';
const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;
/** A request's payload is one act's: a grant, a revocation's scope, an erasure's peer and scope. */
const MAX_PAYLOAD_CHARS = 16 * 1024;

/**
 * The acts a linked install may ask for. **A new pairing with a provider** is one since PLAN M54-6:
 * the linked app runs the ceremony with the provider's desk itself, under the account's key (which
 * it knows; the desk pairs with that), and asks for the pairing it confirmed: the provider's signed
 * listing, the desk, and the share she chose. The install holding the key checks the listing again
 * before it remembers the provider and writes the share. A pairing between two people stays the
 * account key's own ceremony, from the app that holds it.
 */
/**
 * **Her adoption of a release** is one since PLAN M62-3 (ADR-21 §7): turning a plugin on, or taking
 * its newer listing, on a linked install asks the account for the `adopt` row, which the install
 * holding the key writes and the sibling sync brings back.
 */
export const REQUESTED_ACTS = ['grant', 'revoke', 'erasure_request', 'pairing', 'adopt'] as const;
export type RequestedAct = (typeof REQUESTED_ACTS)[number];

export interface AccountRequest {
  /** A ULID, made where she asked. */
  readonly id: string;
  readonly act: RequestedAct;
  /**
   * What she asked for, as JSON text: a grant's payload, a revocation's payload, or an erasure's
   * `{ peer, scope }`. The install that holds the key builds the act from it, with the account key.
   */
  readonly payload: string;
  /** When she asked, on the asking install. */
  readonly at: string;
  /** The asking install's device id. */
  readonly deviceId: string;
  /** The asking install's key, lowercase hex, which signs the request. */
  readonly installKey: string;
  /** The account asked, lowercase hex: a request for one account never stands for another. */
  readonly accountKey: string;
  readonly signature: string;
}

export type RequestFields = Omit<AccountRequest, 'installKey' | 'signature'>;

/** What the signature covers, in one fixed order. */
function message(fields: RequestFields, installKey: string): Uint8Array {
  const body = JSON.stringify([
    fields.accountKey,
    installKey,
    fields.id,
    fields.act,
    fields.payload,
    fields.at,
    fields.deviceId,
  ]);
  return new TextEncoder().encode(REQUEST_CONTEXT + body);
}

const isAct = (value: unknown): value is RequestedAct =>
  typeof value === 'string' && (REQUESTED_ACTS as readonly string[]).includes(value);

const wellFormed = (fields: RequestFields): boolean =>
  typeof fields.id === 'string' &&
  fields.id !== '' &&
  fields.id.length <= 64 &&
  isAct(fields.act) &&
  typeof fields.payload === 'string' &&
  fields.payload.length <= MAX_PAYLOAD_CHARS &&
  typeof fields.at === 'string' &&
  fields.at !== '' &&
  fields.at.length <= 40 &&
  typeof fields.deviceId === 'string' &&
  fields.deviceId !== '' &&
  fields.deviceId.length <= 128 &&
  typeof fields.accountKey === 'string' &&
  HEX_64.test(fields.accountKey);

/** A request, signed with the asking install's seed. */
export function signAccountRequest(installSeed: Uint8Array, fields: RequestFields): AccountRequest {
  if (!wellFormed(fields)) throw new TypeError('an account request names an act, its payload and the account');
  const installKey = bytesToHex(ed25519.getPublicKey(installSeed));
  if (installKey === fields.accountKey) throw new RangeError('the account key signs its acts itself');
  const signed: RequestFields = {
    id: fields.id,
    act: fields.act,
    payload: fields.payload,
    at: fields.at,
    deviceId: fields.deviceId,
    accountKey: fields.accountKey,
  };
  return {
    ...signed,
    installKey,
    signature: bytesToHex(ed25519.sign(message(signed, installKey), installSeed)),
  };
}

/** Whether `value` is a request for `accountKey`, well formed and signed by the install it names. Never throws. */
export function verifyAccountRequest(value: unknown, accountKey: string): value is AccountRequest {
  if (typeof value !== 'object' || value === null) return false;
  const request = value as AccountRequest;
  if (!wellFormed(request) || request.accountKey !== accountKey) return false;
  if (typeof request.installKey !== 'string' || !HEX_64.test(request.installKey)) return false;
  if (request.installKey === accountKey) return false;
  if (typeof request.signature !== 'string' || !HEX_128.test(request.signature)) return false;
  try {
    return ed25519.verify(hexToBytes(request.signature), message(request, request.installKey), hexToBytes(request.installKey));
  } catch {
    return false;
  }
}

/**
 * Why the install that holds the key does not sign what was asked.
 *
 * - `retired`: the asking install was retired from the account. Final.
 * - `not_listed`: the asking install is not on the account's list as this install holds it.
 * - `unreadable`: what it asked for does not make the act (a grant that does not parse, say). Decided
 *   where the act is built, from the payload alone, so it too is the same in any order.
 * - `not_granted`: the asking install is a **helper's** (ADR-34 S11f), and she did not name this act
 *   among those it may ask. Decided against her naming as it stands when the request arrives, and
 *   kept, so a request is still decided once.
 */
export type RequestRefusal = 'retired' | 'not_listed' | 'unreadable' | 'not_granted';

export type RequestDecision = { readonly kind: 'sign' } | { readonly kind: 'refuse'; readonly reason: RequestRefusal };

/**
 * What the install that holds the account key does with a verified request, given the account's
 * install rows as it holds them: sign it for any install on the list, refuse it from one retired.
 * A function of the request and the list alone (the receive rule), so the same request reads to
 * the same act in any order and however often it arrives; `forwarding` in the identity part keeps
 * each decision once, so an act is signed once.
 */
export function decideRequest(request: AccountRequest, installs: readonly InstallRow[], accountKey: string): RequestDecision {
  const install = foldInstalls(installs, accountKey).find(
    (one) => one.installKey === request.installKey && one.deviceId === request.deviceId,
  );
  if (install === undefined) return { kind: 'refuse', reason: 'not_listed' };
  if (install.retiredAt !== null) return { kind: 'refuse', reason: 'retired' };
  return { kind: 'sign' };
}

/**
 * What the install that holds the key tells the asking install, once it has decided: the act it
 * signed (by the act row's id), or why it did not. It travels in a frame the account key sealed, so
 * it needs no signature of its own.
 */
export interface RequestAnswer {
  readonly request: string;
  readonly outcome: 'signed' | 'refused';
  /** The id of the act row the account key's install wrote, when signed. */
  readonly act: string | null;
  readonly reason: RequestRefusal | null;
}

/** Whether `value` reads as an answer. Never throws. */
export function isRequestAnswer(value: unknown): value is RequestAnswer {
  if (typeof value !== 'object' || value === null) return false;
  const answer = value as RequestAnswer;
  if (typeof answer.request !== 'string' || answer.request === '' || answer.request.length > 64) return false;
  if (answer.outcome === 'signed') return typeof answer.act === 'string' && answer.act !== '' && answer.reason === null;
  if (answer.outcome === 'refused')
    return (
      answer.act === null &&
      (answer.reason === 'retired' ||
        answer.reason === 'not_listed' ||
        answer.reason === 'unreadable' ||
        answer.reason === 'not_granted')
    );
  return false;
}
