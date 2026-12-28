import { bytesToHex, fromBase64, hexToBytes, sha256, toBase64 } from '../deps.ts';
import { codeFrom, createPairingNonce, PAIRING_NONCE_BYTES, type ConfirmationCode } from '../pairing.ts';
import type { InstallRow } from './installs.ts';

/**
 * **Linking a second app to her account** (ADR-34 §4 as amended 2026-11-08; PLAN M48-2), on one
 * phone, with nothing leaving it. The first app holds the account key; the second has made an
 * install key of its own, which never becomes the account's secret (founder, Q1).
 *
 * The same three steps as two people pairing (ADR-18 §4, `pairing.ts`), so a copied code is no
 * use to whoever copies it:
 *
 * 1. **The offer**, shown by the first app: the account key and a commitment to a nonce.
 * 2. **The answer**, from the second app: its install key, its device id and a nonce of its own.
 * 3. **The reveal**, from the first app: its nonce. Both apps now show the same four pictures and
 *    six digits, from both keys and both nonces, and she says they match on both. Only then does
 *    the first app sign the install's join row (`signInstallRow`), which the reveal's sequel, the
 *    **grant**, carries to the second app.
 *
 * Every message is a `tapp://link/1/` string, and every hash is under a link context, so no link
 * message or code can pass for a pairing's, or the other way.
 */
export const LINK_URI_PREFIX = 'tapp://link/1/';

const utf8 = (text: string) => new TextEncoder().encode(text);
const COMMIT_CONTEXT = utf8('tapp-account/link-commit/v1');
const CONFIRM_CONTEXT = utf8('tapp-account/link-confirm/v1');
const HEX_64 = /^[0-9a-f]{64}$/;
const NONCE = new RegExp(`^[0-9a-f]{${PAIRING_NONCE_BYTES * 2}}$`);
const COMMITMENT = /^[0-9a-f]{32}$/;

export type LinkMessage =
  | { readonly step: 'offer'; readonly account: string; readonly commitment: string }
  | { readonly step: 'answer'; readonly account: string; readonly install: string; readonly deviceId: string; readonly nonce: string }
  | { readonly step: 'reveal'; readonly account: string; readonly install: string; readonly nonce: string }
  | { readonly step: 'grant'; readonly join: InstallRow };

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** A fresh link nonce, as hex. One per link, never reused. */
export const createLinkNonce = createPairingNonce;

/** What the offer carries: a commitment to the first app's nonce, bound to the account key. */
export function linkCommitment(account: string, nonce: string): string {
  if (!HEX_64.test(account) || !NONCE.test(nonce)) throw new TypeError('a link commitment needs an account key and a nonce');
  return bytesToHex(sha256(concat([COMMIT_CONTEXT, hexToBytes(account), hexToBytes(nonce)])).subarray(0, 16));
}

/** Whether a revealed nonce opens the offer's commitment: the second app's check. */
export function opensLinkCommitment(account: string, commitment: string, nonce: string): boolean {
  if (!HEX_64.test(account) || !COMMITMENT.test(commitment) || !NONCE.test(nonce)) return false;
  return linkCommitment(account, nonce) === commitment;
}

/** The code both apps show, from the account key, the install key and both nonces, by role. */
export function linkConfirmation(input: {
  readonly account: string;
  readonly install: string;
  readonly accountNonce: string;
  readonly installNonce: string;
}): ConfirmationCode {
  const { account, install, accountNonce, installNonce } = input;
  if (!HEX_64.test(account) || !HEX_64.test(install) || !NONCE.test(accountNonce) || !NONCE.test(installNonce))
    throw new TypeError('a link confirmation needs two keys and two nonces');
  if (account === install) throw new RangeError('an install key is never the account key');
  return codeFrom(sha256(concat([CONFIRM_CONTEXT, hexToBytes(account), hexToBytes(install), hexToBytes(accountNonce), hexToBytes(installNonce)])));
}

/** A link message as the string one app shows and the other reads. */
export function encodeLinkMessage(message: LinkMessage): string {
  const body = toBase64(utf8(JSON.stringify(message))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${LINK_URI_PREFIX}${body}`;
}

/** A link message read back, or null. What it says is checked by the step that reads it. */
export function decodeLinkMessage(text: string): LinkMessage | null {
  const trimmed = text.trim();
  if (!trimmed.toLowerCase().startsWith(LINK_URI_PREFIX)) return null;
  let value: unknown;
  try {
    const body = trimmed.slice(LINK_URI_PREFIX.length).replace(/-/g, '+').replace(/_/g, '/');
    value = JSON.parse(new TextDecoder().decode(fromBase64(body + '='.repeat((4 - (body.length % 4)) % 4))));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const message = value as Record<string, unknown>;
  const hex = (key: string, pattern: RegExp) => typeof message[key] === 'string' && pattern.test(message[key] as string);
  switch (message['step']) {
    case 'offer':
      return hex('account', HEX_64) && hex('commitment', COMMITMENT)
        ? { step: 'offer', account: message['account'] as string, commitment: message['commitment'] as string }
        : null;
    case 'answer':
      return hex('account', HEX_64) && hex('install', HEX_64) && hex('nonce', NONCE) && typeof message['deviceId'] === 'string' && message['deviceId'] !== ''
        ? { step: 'answer', account: message['account'] as string, install: message['install'] as string, deviceId: message['deviceId'] as string, nonce: message['nonce'] as string }
        : null;
    case 'reveal':
      return hex('account', HEX_64) && hex('install', HEX_64) && hex('nonce', NONCE)
        ? { step: 'reveal', account: message['account'] as string, install: message['install'] as string, nonce: message['nonce'] as string }
        : null;
    case 'grant':
      return typeof message['join'] === 'object' && message['join'] !== null ? { step: 'grant', join: message['join'] as InstallRow } : null;
    default:
      return null;
  }
}
