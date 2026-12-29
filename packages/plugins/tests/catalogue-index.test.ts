import { createPrivateKey, sign } from 'node:crypto';

import { sha256Hex } from '@cosys/crypto/hash';
import { describe, expect, it } from 'vitest';

import { operatorRevokedBytes as peerOperatorRevokedBytes } from '../../peer/src/operator-directory.ts';
import {
  catalogueAsOf,
  indexAge,
  indexBytes,
  indexProblem,
  operatorRevokedBytes,
  type CatalogueIndexStatement,
  type SignedCatalogueIndex,
} from '../src/catalogue-index.ts';
import vectors from '../src/catalogue-index-vectors.json';
import listingVectors from '../src/listing-vectors.json';
import type { SignedListing, SignedRevocation } from '../src/listing.ts';

/**
 * The catalogue's signed index on the phone (PLAN M22-10 and M63-3): the vectors the Node signer
 * writes, an index refused for each reason, and the catalogue read as of the newest index held.
 */

const TRUSTED = [vectors.signer];
const EARLY = vectors.early as unknown as SignedCatalogueIndex;
const LATER = vectors.later as unknown as SignedCatalogueIndex;
const RATED = listingVectors.rated as unknown as SignedListing;
const NOW = Date.parse('2026-11-05T00:00:00.000Z');
const KEY = createPrivateKey({
  key: Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'),
    Buffer.from(vectors.seed, 'hex'),
  ]),
  format: 'der',
  type: 'pkcs8',
});
const signed = (statement: CatalogueIndexStatement): SignedCatalogueIndex => ({
  statement,
  signer: vectors.signer,
  signature: sign(null, indexBytes(statement), KEY).toString('hex'),
});

describe('the catalogue’s signed index', () => {
  it('has the vectors’ bytes, and the operator revocation’s bytes are @cosys/peer’s', () => {
    expect(sha256Hex(indexBytes(EARLY.statement))).toBe(vectors.earlyBytesSha256);
    expect(sha256Hex(indexBytes(LATER.statement))).toBe(vectors.laterBytesSha256);
    const op = EARLY.statement.operatorsRevoked[0]!.statement;
    expect(operatorRevokedBytes(op)).toEqual(peerOperatorRevokedBytes(op));
  });

  it('verifies both vectors, and lists the listing only before its revocation', () => {
    expect(indexProblem(EARLY, TRUSTED, NOW)).toBeNull();
    expect(indexProblem(LATER, TRUSTED, NOW)).toBeNull();
    expect(EARLY.statement.listings.map((l) => l.listing.manifest.id)).toEqual(['example-threads']);
    expect(LATER.statement.listings).toEqual([]);
  });

  it('refuses an index it cannot believe, and one no newer than the one held', () => {
    expect(indexProblem(EARLY, ['f'.repeat(64)], NOW)).toBe('signer');
    const moved = {
      ...EARLY,
      statement: { ...EARLY.statement, issuedAt: '2026-10-29T00:00:00.000Z' },
    };
    expect(indexProblem(moved, TRUSTED, NOW)).toBe('signature');
    expect(
      indexProblem(
        { ...EARLY, statement: { ...EARLY.statement, listings: 'x' } } as never,
        TRUSTED,
        NOW,
      ),
    ).toBe('shape');
    expect(indexProblem(EARLY, TRUSTED, Date.parse('2026-10-26T00:00:00.000Z'))).toBe('not_yet');
    expect(indexProblem(EARLY, TRUSTED, NOW, LATER.statement.issuedAt)).toBe('not_newer');
    expect(indexProblem(LATER, TRUSTED, NOW, LATER.statement.issuedAt)).toBe('not_newer');
    expect(indexProblem(LATER, TRUSTED, NOW, EARLY.statement.issuedAt)).toBeNull();
  });

  it('refuses an index whose statements are not all its key’s and of its date', () => {
    // Signed by the directory key, but listing a plugin its own revocation ended.
    const revoked = listingVectors.revoked as unknown as SignedRevocation;
    const stale = signed({ ...LATER.statement, listings: [RATED] });
    expect(indexProblem(stale, TRUSTED, NOW)).toBe('statement');
    // Carrying a revocation dated after the index was issued.
    const early = signed({ ...EARLY.statement, listings: [], revoked: [revoked] });
    expect(indexProblem(early, TRUSTED, NOW)).toBe('statement');
    // An operator's revocation with a signature that is not its own.
    const op = EARLY.statement.operatorsRevoked[0]!;
    const forged = signed({
      ...EARLY.statement,
      operatorsRevoked: [{ ...op, statement: { ...op.statement, id: 'another-relay' } }],
    });
    expect(indexProblem(forged, TRUSTED, NOW)).toBe('statement');
  });
});

describe('the catalogue as of the newest index held (PLAN M63-3)', () => {
  it('says the date it reads as of, and with no index says it has none', () => {
    const held = catalogueAsOf([RATED], [], null, TRUSTED, NOW);
    expect(held.asOf).toBeNull();
    expect([...held.listed.keys()]).toEqual(['example-threads']);
    const early = catalogueAsOf([], [], EARLY, TRUSTED, NOW);
    expect(early.asOf).toBe(EARLY.statement.issuedAt);
    expect([...early.listed.keys()]).toEqual(['example-threads']);
  });

  it('ends a listing the phone holds once the index carries its revocation', () => {
    const later = catalogueAsOf([RATED], [], LATER, TRUSTED, NOW);
    expect(later.asOf).toBe(LATER.statement.issuedAt);
    expect(later.listed.size).toBe(0);
  });

  it('says how old the index is, in whole days', () => {
    expect(indexAge(LATER, NOW)).toBe(3);
    expect(indexAge(LATER, Date.parse(LATER.statement.issuedAt) - 1)).toBe(0);
  });
});
