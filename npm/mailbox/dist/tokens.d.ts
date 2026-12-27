/**
 * Two keys and two jobs. A person proves who they are with their Ed25519 identity key, over a
 * challenge. CouchDB cannot check Ed25519, so the service answers with a short-lived ES256 token,
 * which it can. The ES256 key belongs to the service and says nothing about anyone; no server ever
 * sees an identity key.
 *
 * @module
 */
import { type KeyObject } from 'node:crypto';
/** What a token lets its holder do in one mailbox. */
export type Role = 'deposit' | 'collect';
/** An identity key in hex, as Node's verifier takes one. */
export declare function ed25519PublicKeyFromHex(hex: string): KeyObject;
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
export declare function challengeBytes({ nonce, identityHex, database, role }: ChallengeParts): Uint8Array;
/** A fresh nonce for one challenge. */
export declare function newNonce(): string;
/** Whether the signature over that challenge is the named key's. Never throws. */
export declare function verifyChallenge({ nonce, identityHex, database, role, signatureBase64, }: ChallengeParts & {
    readonly signatureBase64: string;
}): boolean;
/**
 * Mints the ES256 token CouchDB will accept.
 *
 * `sub` is the caller, `_couchdb.roles` is what `validate_doc_update` reads, and the lifetime is
 * deliberately short: the token is a receipt for a proof that was just made, not a credential
 * anybody stores.
 */
export declare function mintToken({ privateKeyPem, identityHex, database, role, allowFrom, memberRoles, ttlSeconds, kid, now, }: {
    readonly privateKeyPem: string;
    readonly identityHex: string;
    readonly database: string;
    readonly role: Role;
    readonly allowFrom?: readonly string[];
    readonly memberRoles?: readonly string[];
    readonly ttlSeconds?: number;
    readonly kid?: string;
    readonly now?: () => number;
}): string;
/** A short name for a key, to tell two apart in a log. */
export declare function keyFingerprint(pem: string | Uint8Array): string;
