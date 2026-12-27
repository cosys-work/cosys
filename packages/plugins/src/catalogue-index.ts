/**
 * **The catalogue's signed index, as a phone reads it** (ADR-21 §4 as decided 2026-11-27, call E1;
 * ADR-38 §3 as amended 2026-11-27; PLAN M22-10 and M63-3). One document the directory key signs:
 * every listing in force, every revocation of a listing and every revocation of an operator's
 * entry, with the time it was issued. `server/catalogue-index.mjs` signs it, and both halves pass
 * `catalogue-index-vectors.json`.
 *
 * **Valid as of a dated list.** "No revocation of it is held" asks for an absence
 * (`valid_asks_absence`): a phone that never hears a revocation keeps trusting the listing. The
 * index's signature turns that into a fact with a date (`valid_asOf_positive`): as of `issuedAt`,
 * these are all the revocations there were. A phone reads its listings and operator entries as of
 * the newest index it holds, says how old that index is (`indexAge`), and refuses one older than it
 * holds (`indexProblem`). A revocation that reached it another way, by a link or from a peer, still
 * ends what it names: revocations only add.
 *
 * @module
 */
import { hexToBytes } from '@cosys/crypto/hash';
import { verifySignature } from '@cosys/crypto/signing';

import {
  canonical,
  catalogueIndex,
  listingProblem,
  revocationValid,
  signedBy,
  type SignedListing,
  type SignedRevocation,
} from './listing.ts';

export const INDEX_CONTEXT = 'tapp-catalogue-index/v1';

const DAY = 86_400_000;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

/** An operator's revocation, as `@cosys/peer`'s `operator-directory` signs and reads it. */
export interface IndexedOperatorRevoked {
  readonly statement: {
    readonly version: 1;
    readonly claim: 'revoked';
    readonly id: string;
    readonly revokedAt: string;
  };
  readonly signer: string;
  readonly signature: string;
}

export interface CatalogueIndexStatement {
  readonly version: 1;
  readonly claim: 'index';
  /** When the directory key issued it: the time the list is complete as of. */
  readonly issuedAt: string;
  readonly listings: readonly SignedListing[];
  readonly revoked: readonly SignedRevocation[];
  readonly operatorsRevoked: readonly IndexedOperatorRevoked[];
}

export interface SignedCatalogueIndex {
  readonly statement: CatalogueIndexStatement;
  readonly signer: string;
  readonly signature: string;
}

export function indexBytes(statement: CatalogueIndexStatement): Uint8Array {
  return new TextEncoder().encode(`${INDEX_CONTEXT}\n${canonical(statement)}`);
}

/**
 * An operator's revocation's bytes: `@cosys/peer`'s `operatorRevokedBytes`, copied so this package
 * imports no other; the tests hold the two equal.
 */
export function operatorRevokedBytes(statement: IndexedOperatorRevoked['statement']): Uint8Array {
  return new TextEncoder().encode(
    `tapp-operator-directory/revoked/v1\n${JSON.stringify([statement.version, statement.claim, statement.id, statement.revokedAt])}`,
  );
}

/**
 * Why a phone refuses an index, or `null`:
 *
 * - `shape`, `signer`, `signature`: not an index one of the trusted keys signed;
 * - `not_yet`: issued more than a day after `now` (a day's grace, as a listing has);
 * - `statement`: a statement in it is not the same key's, or is dated after the index;
 * - `not_newer`: issued no later than the index already held (`heldIssuedAt`), so it would move
 *   the phone's date back.
 */
export type IndexProblem = 'shape' | 'signer' | 'signature' | 'not_yet' | 'statement' | 'not_newer';

export function indexProblem(
  signed: SignedCatalogueIndex,
  trustedSigners: readonly string[],
  now: number = Date.now(),
  heldIssuedAt?: string,
): IndexProblem | null {
  const s = signed?.statement;
  if (
    s?.version !== 1 ||
    s.claim !== 'index' ||
    typeof s.issuedAt !== 'string' ||
    Number.isNaN(Date.parse(s.issuedAt)) ||
    !Array.isArray(s.listings) ||
    !Array.isArray(s.revoked) ||
    !Array.isArray(s.operatorsRevoked)
  )
    return 'shape';
  const problem = signedBy(signed.signature, () => indexBytes(s), signed.signer, trustedSigners);
  if (problem !== null) return problem;
  const issued = Date.parse(s.issuedAt);
  if (issued > now + DAY) return 'not_yet';
  const own = [signed.signer];
  const after = (at: string) => Date.parse(at) > issued;
  for (const r of s.revoked)
    if (!revocationValid(r, own) || after(r.statement.revokedAt)) return 'statement';
  for (const r of s.operatorsRevoked)
    if (!operatorRevokedValid(r, own) || after(r.statement.revokedAt)) return 'statement';
  for (const l of s.listings) {
    // In force when it was issued, by its own signature and the index's revocations.
    if (listingProblem(l, own, s.revoked, issued) !== null || after(l.listing.issuedAt))
      return 'statement';
  }
  if (heldIssuedAt !== undefined && issued <= Date.parse(heldIssuedAt)) return 'not_newer';
  return null;
}

function operatorRevokedValid(r: IndexedOperatorRevoked, signers: readonly string[]): boolean {
  const s = r?.statement;
  if (
    s?.version !== 1 ||
    s.claim !== 'revoked' ||
    typeof s.id !== 'string' ||
    typeof s.revokedAt !== 'string' ||
    Number.isNaN(Date.parse(s.revokedAt)) ||
    typeof r.signer !== 'string' ||
    !HEX64.test(r.signer) ||
    !signers.includes(r.signer) ||
    typeof r.signature !== 'string' ||
    !HEX128.test(r.signature)
  )
    return false;
  return verifySignature(hexToBytes(r.signature), operatorRevokedBytes(s), hexToBytes(r.signer));
}

/** How old the index is at `now`, in whole days: what a phone says beside what it read from it. */
export function indexAge(index: SignedCatalogueIndex, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - Date.parse(index.statement.issuedAt)) / DAY));
}

/**
 * **The catalogue as of the newest index held** (PLAN M63-3): `catalogueIndex` over the listings
 * and revocations the phone holds and those the index carries, with the date it is read as of.
 * `asOf` is `null` when no index is held: then the answer rests only on no revocation having
 * reached the phone, and a screen says so rather than a date.
 */
export function catalogueAsOf(
  listings: readonly SignedListing[],
  revocations: readonly SignedRevocation[],
  index: SignedCatalogueIndex | null,
  trustedSigners: readonly string[],
  now: number = Date.now(),
): { readonly listed: ReadonlyMap<string, SignedListing>; readonly asOf: string | null } {
  if (index === null)
    return { listed: catalogueIndex(listings, trustedSigners, revocations, now), asOf: null };
  return {
    listed: catalogueIndex(
      [...listings, ...index.statement.listings],
      trustedSigners,
      [...revocations, ...index.statement.revoked],
      now,
    ),
    asOf: index.statement.issuedAt,
  };
}
