/**
 * Two keys and two jobs. A person proves who they are with their Ed25519 identity key, over a
 * challenge. CouchDB cannot check Ed25519, so the service answers with a short-lived ES256 token,
 * which it can. The ES256 key belongs to the service and says nothing about anyone; no server ever
 * sees an identity key.
 *
 * @module
 */

import { Buffer } from 'node:buffer';
import {
  createHash,
  createPublicKey,
  createPrivateKey,
  randomBytes,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';

/** What a token lets its holder do in one mailbox. */
export type Role = 'deposit' | 'collect';

const base64url = (input: string | Uint8Array): string =>
  Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Raw 32-byte Ed25519 public keys wrapped as SPKI, which is what node's verifier wants. */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

/** An identity key in hex, as Node's verifier takes one. */
export function ed25519PublicKeyFromHex(hex: string): KeyObject {
  if (!/^[0-9a-f]{64}$/.test(hex))
    throw new Error('an identity key is 64 lowercase hex characters');
  return createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(hex, 'hex')]),
    format: 'der',
    type: 'spki',
  });
}

/** What a challenge is over. */
export interface ChallengeParts {
  readonly nonce: string;
  readonly identityHex: string;
  readonly database: string;
  readonly role: string;
}

/**
 * The challenge a caller signs.
 *
 * It names the key, the database and the role being asked for, so a signature collected for one
 * purpose cannot be replayed for another — a `deposit` proof cannot become a `collect` proof,
 * which is the whole point of the two roles.
 */
export function challengeBytes({ nonce, identityHex, database, role }: ChallengeParts): Uint8Array {
  return Buffer.from(
    `tapp-mailbox-challenge/v1\n${nonce}\n${identityHex}\n${database}\n${role}`,
    'utf8',
  );
}

/** A fresh nonce for one challenge. */
export function newNonce(): string {
  return randomBytes(16).toString('hex');
}

/** Whether the signature over that challenge is the named key's. Never throws. */
export function verifyChallenge({
  nonce,
  identityHex,
  database,
  role,
  signatureBase64,
}: ChallengeParts & { readonly signatureBase64: string }): boolean {
  try {
    return verify(
      null,
      challengeBytes({ nonce, identityHex, database, role }),
      ed25519PublicKeyFromHex(identityHex),
      Buffer.from(signatureBase64, 'base64'),
    );
  } catch {
    return false;
  }
}

/**
 * Mints the ES256 token CouchDB will accept.
 *
 * `sub` is the caller, `_couchdb.roles` is what `validate_doc_update` reads, and the lifetime is
 * deliberately short: the token is a receipt for a proof that was just made, not a credential
 * anybody stores.
 */
export function mintToken({
  privateKeyPem,
  identityHex,
  database,
  role,
  allowFrom = [],
  memberRoles = [],
  ttlSeconds = 300,
  kid = 'mailbox',
  now = Date.now,
}: {
  readonly privateKeyPem: string;
  readonly identityHex: string;
  readonly database: string;
  readonly role: Role;
  readonly allowFrom?: readonly string[];
  readonly memberRoles?: readonly string[];
  readonly ttlSeconds?: number;
  readonly kid?: string;
  readonly now?: () => number;
}): string {
  const issuedAt = Math.floor(now() / 1000);
  // Two kinds of role, and the distinction is load-bearing.
  //
  // `role` and `dep-<key>` are what `validate_doc_update` reads: they say what this caller may
  // *do*. `memberRoles` are what CouchDB's per-database security reads: they say *where*, so each
  // names the mailbox it belongs to. A member role called plainly "collect" would open them all.
  const roles = [role, ...allowFrom.map((key) => `dep-${key}`), ...memberRoles];
  // The `kid` is named rather than left to default: CouchDB looks a key up as `<family>:<kid>`
  // and reports an absent or unparseable key identically ("Unknown kid"), so a named key is
  // the difference between a misconfiguration you can see and one you cannot.
  const header = { alg: 'ES256', typ: 'JWT', kid };
  const claims = {
    sub: identityHex,
    aud: database,
    iat: issuedAt,
    exp: issuedAt + ttlSeconds,
    '_couchdb.roles': roles,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  // JOSE wants the raw r||s pair; node's default DER encoding is not that, and a token signed
  // the default way verifies nowhere.
  const signature = sign('sha256', Buffer.from(signingInput), {
    key: createPrivateKey(privateKeyPem),
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${base64url(signature)}`;
}

/** A short name for a key, to tell two apart in a log. */
export function keyFingerprint(pem: string | Uint8Array): string {
  return createHash('sha256').update(pem).digest('hex').slice(0, 16);
}
