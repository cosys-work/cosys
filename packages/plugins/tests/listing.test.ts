import { describe, expect, it } from 'vitest';

import { bytesToHex, hexToBytes, sha256Hex } from '@cosys/crypto/hash';
import { sign } from '@cosys/crypto/signing';

import {
  catalogueIndex,
  catalogueStandings,
  decodeListingLink,
  encodeListingLink,
  listingBytes,
  listingDigest,
  listingProblem,
  revocationBytes,
  revocationValid,
  signedListingOf,
  signedRevocationOf,
  type PluginListing,
  type SignedListing,
  type SignedRevocation,
  AGE_BANDS,
  ageGateProblem,
} from '../src/listing.ts';
import vectors from '../src/listing-vectors.json';

const SEED = hexToBytes(vectors.seed);
const TRUSTED = [vectors.signer];
const SIGNED = vectors.signed as SignedListing;
const REVOKED = vectors.revoked as SignedRevocation;
const NOW = Date.parse('2026-10-26T00:00:00.000Z');

function signedWith(listing: PluginListing, seed = SEED): SignedListing {
  return {
    listing,
    signer: vectors.signer,
    signature: bytesToHex(sign(listingBytes(listing), seed)),
  };
}

function revocationAt(revokedAt: string, plugin = SIGNED.listing.manifest.id): SignedRevocation {
  const statement = { version: 1, claim: 'revoked', plugin, revokedAt } as const;
  return {
    statement,
    signer: vectors.signer,
    signature: bytesToHex(sign(revocationBytes(statement), SEED)),
  };
}

describe('a listing, as the Node half signs it', () => {
  it('builds the same bytes and signature as server/listing.mjs', () => {
    expect(sha256Hex(listingBytes(SIGNED.listing))).toBe(vectors.bytesSha256);
    expect(signedWith(SIGNED.listing).signature).toBe(SIGNED.signature);
    expect(listingProblem(SIGNED, TRUSTED, [], NOW)).toBeNull();
  });

  it('reads the same bytes whatever order a writer put the keys in', () => {
    const reordered = JSON.parse(
      JSON.stringify({ ...SIGNED.listing, manifest: { ...SIGNED.listing.manifest } }),
    ) as Record<string, unknown>;
    const shuffled = Object.fromEntries(Object.entries(reordered).reverse()) as unknown as PluginListing;
    expect(listingProblem({ ...SIGNED, listing: shuffled }, TRUSTED, [], NOW)).toBeNull();
  });

  it('verifies the Node revocation and its link round trip', () => {
    expect(revocationValid(REVOKED, TRUSTED)).toBe(true);
    expect(decodeListingLink(vectors.link)).toEqual(SIGNED);
    expect(decodeListingLink(encodeListingLink(SIGNED))).toEqual(SIGNED);
    expect(decodeListingLink(` Tapp://Plugin/1/${vectors.link.slice(16)}\n`)).toEqual(SIGNED);
  });
});

describe('what a listing must be to be believed', () => {
  it('refuses a key nobody pinned, with nothing pinned too', () => {
    expect(listingProblem(SIGNED, [], [], NOW)).toBe('signer');
    expect(listingProblem(SIGNED, ['ab'.repeat(32)], [], NOW)).toBe('signer');
  });

  it('refuses a changed field, a module above all', () => {
    const swapped = {
      ...SIGNED,
      listing: {
        ...SIGNED.listing,
        manifest: {
          ...SIGNED.listing.manifest,
          module: { ...SIGNED.listing.manifest.module, sha256: 'ef'.repeat(32) },
        },
      },
    };
    expect(listingProblem(swapped, TRUSTED, [], NOW)).toBe('signature');
    const granted = {
      ...SIGNED,
      listing: {
        ...SIGNED.listing,
        manifest: { ...SIGNED.listing.manifest, grants: ['read', 'describe', 'suggest'] as const },
      },
    } as SignedListing;
    expect(listingProblem(granted, TRUSTED, [], NOW)).toBe('signature');
  });

  it('refuses a core plugin and a manifest the host would refuse', () => {
    const core = signedWith({
      ...SIGNED.listing,
      manifest: { ...SIGNED.listing.manifest, provider: 'core' },
    });
    expect(listingProblem(core, TRUSTED, [], NOW)).toBe('shape');
    const unread = signedWith({
      ...SIGNED.listing,
      manifest: { ...SIGNED.listing.manifest, reads: [] },
    });
    expect(listingProblem(unread, TRUSTED, [], NOW)).toBe('shape');
    expect(listingProblem(null as never, TRUSTED, [], NOW)).toBe('shape');
  });

  it('holds the dates, with a day of grace either side', () => {
    const expires = Date.parse(SIGNED.listing.expiresAt);
    const issued = Date.parse(SIGNED.listing.issuedAt);
    expect(listingProblem(SIGNED, TRUSTED, [], expires + 23 * 3_600_000)).toBeNull();
    expect(listingProblem(SIGNED, TRUSTED, [], expires + 25 * 3_600_000)).toBe('expired');
    expect(listingProblem(SIGNED, TRUSTED, [], issued - 25 * 3_600_000)).toBe('not_yet');
    const long = signedWith({
      ...SIGNED.listing,
      expiresAt: new Date(issued + 401 * 86_400_000).toISOString(),
    });
    expect(listingProblem(long, TRUSTED, [], NOW)).toBe('too_long');
  });
});

describe('revocation', () => {
  it('ends every listing of the plugin issued at or before it', () => {
    expect(listingProblem(SIGNED, TRUSTED, [REVOKED], NOW)).toBe('revoked');
    expect(listingProblem(SIGNED, TRUSTED, [revocationAt(SIGNED.listing.issuedAt)], NOW)).toBe(
      'revoked',
    );
  });

  it('leaves a later listing, another plugin and a revocation nobody trusted', () => {
    const relisted = signedWith({
      ...SIGNED.listing,
      issuedAt: '2026-11-02T00:00:00.000Z',
      expiresAt: '2027-11-02T00:00:00.000Z',
    });
    expect(listingProblem(relisted, TRUSTED, [REVOKED], Date.parse('2026-11-03'))).toBeNull();
    expect(
      listingProblem(SIGNED, TRUSTED, [revocationAt('2026-11-01T00:00:00.000Z', 'other')], NOW),
    ).toBeNull();
    const forged = { ...REVOKED, signature: 'ab'.repeat(64) };
    expect(revocationValid(forged, TRUSTED)).toBe(false);
    expect(listingProblem(SIGNED, TRUSTED, [forged], NOW)).toBeNull();
    expect(listingProblem(SIGNED, TRUSTED, [{ ...REVOKED, signer: 'ab'.repeat(32) }], NOW)).toBe(
      null,
    );
  });
});

describe('the index', () => {
  it('keeps the newest believed listing of each plugin and nothing refused', () => {
    const newer = signedWith({
      ...SIGNED.listing,
      manifest: { ...SIGNED.listing.manifest, version: '1.3.0' },
      issuedAt: '2026-10-25T12:00:00.000Z',
    });
    const forged = { ...SIGNED, signature: 'ab'.repeat(64) };
    const index = catalogueIndex([SIGNED, forged, newer], TRUSTED, [], NOW);
    expect([...index.keys()]).toEqual(['example-threads']);
    expect(index.get('example-threads')?.listing.manifest.version).toBe('1.3.0');
    expect(catalogueIndex([SIGNED, newer], TRUSTED, [REVOKED], NOW).size).toBe(0);
  });

  it('adds what ended of a chosen plugin, with the reason, and nothing untrusted', () => {
    const other = signedWith({
      ...SIGNED.listing,
      manifest: { ...SIGNED.listing.manifest, id: 'example-other' },
      expiresAt: '2026-10-20T00:00:00.000Z',
      issuedAt: '2026-10-01T00:00:00.000Z',
    });
    const forged = {
      ...SIGNED,
      listing: { ...SIGNED.listing, manifest: { ...SIGNED.listing.manifest, id: 'forged' } },
    };
    const standings = (chosen: (id: string) => boolean) =>
      catalogueStandings([SIGNED, other, forged], TRUSTED, [REVOKED], NOW, chosen).map(
        ({ signed, standing }) => [signed.listing.manifest.id, standing],
      );
    expect(standings(() => true)).toEqual([
      ['example-threads', 'revoked'],
      ['example-other', 'lapsed'],
    ]);
    expect(standings(() => false)).toEqual([]);
    expect(
      catalogueStandings([SIGNED, other], TRUSTED, [], NOW, () => false).map(
        ({ standing }) => standing,
      ),
    ).toEqual(['listed']);
  });

  it('names a listing by the digest of its signed bytes', () => {
    expect(listingDigest(SIGNED)).toBe(vectors.bytesSha256);
  });
});

describe('reading listings off the wire', () => {
  it('keeps a well-formed listing and revocation and drops the rest', () => {
    expect(signedListingOf(JSON.parse(JSON.stringify(SIGNED)))).toEqual(SIGNED);
    expect(signedListingOf({ ...SIGNED, listing: { ...SIGNED.listing, extra: 1 } })).toBeNull();
    expect(signedListingOf('a listing')).toBeNull();
    expect(signedRevocationOf(JSON.parse(JSON.stringify(REVOKED)))).toEqual(REVOKED);
    expect(signedRevocationOf({ ...REVOKED, statement: { claim: 'kept' } })).toBeNull();
    expect(decodeListingLink('tapp://plugin/1/not-json')).toBeNull();
    expect(decodeListingLink('tapp://clinic/1/abc')).toBeNull();
  });
});

describe('the age band and the contact (App Store 4.7.1 and 4.7.5; ADR-21 calls 8 and 9)', () => {
  const RATED = vectors.rated as SignedListing;
  const AT = Date.parse('2026-10-26T00:00:00.000Z');

  it('verifies a rated listing, and still verifies one signed before bands existed', () => {
    expect(listingProblem(RATED, [vectors.signer], [], AT)).toBeNull();
    expect(listingProblem(SIGNED, [vectors.signer], [], AT)).toBeNull();
    expect(RATED.listing.contact).toBe('reports@provider.example');
  });

  it('turns on only a plugin at or below the app’s band, and none that carries no band', () => {
    expect(ageGateProblem(RATED.listing, '12+')).toBeNull();
    expect(ageGateProblem(RATED.listing, '17+')).toBeNull();
    expect(ageGateProblem(RATED.listing, '9+')).toBe('above');
    expect(ageGateProblem({ ageRating: '17+' }, '12+')).toBe('above');
    expect(ageGateProblem({ ageRating: '4+' }, '4+')).toBeNull();
    expect(ageGateProblem(SIGNED.listing, '17+')).toBe('unrated');
    expect([...AGE_BANDS]).toEqual(['4+', '9+', '12+', '17+']);
  });

  it('refuses a band outside the four and a contact that is neither an address nor a page', () => {
    const signedWith = (listing: object) => ({ ...RATED, listing }) as SignedListing;
    expect(listingProblem(signedWith({ ...RATED.listing, ageRating: '18+' }), [vectors.signer], [], AT)).toBe('shape');
    expect(listingProblem(signedWith({ ...RATED.listing, contact: 'call us' }), [vectors.signer], [], AT)).toBe('shape');
  });
});
