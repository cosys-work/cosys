import { describe, expect, it } from 'vitest';
import { bytesToHex, sha256Hex } from '@cosys/crypto/hash';
import { generateSigningKey, sign, signingPublicKey } from '@cosys/crypto/signing';

import { revocationBytes, type Revocation, type SignedRevocation } from '../src/listing.ts';
import {
  DESK_PRODUCT,
  decodeReleaseLink,
  encodeReleaseLink,
  installerMatches,
  releaseBytes,
  releaseDigest,
  releaseProblem,
  signedReleaseOf,
  type DeskRelease,
  type SignedRelease,
} from '../src/release.ts';

const DIRECTORY = generateSigningKey();
const directory = bytesToHex(signingPublicKey(DIRECTORY));
const STRANGER = generateSigningKey();
const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const INSTALLER = new Uint8Array(4096).map((_, index) => (index * 13) % 251);

const statement = (over: Partial<DeskRelease> = {}): DeskRelease => ({
  version: 1,
  product: DESK_PRODUCT,
  release: '1.4.0',
  schema: 42,
  issuedAt: '2026-12-10T00:00:00.000Z',
  expiresAt: '2027-06-10T00:00:00.000Z',
  platforms: {
    'windows-x86_64': {
      file: 'CoSys.Care_1.4.0_x64-setup.exe',
      bytes: INSTALLER.length,
      sha256: sha256Hex(INSTALLER),
    },
  },
  ...over,
});

const signed = (value: DeskRelease, key = DIRECTORY): SignedRelease => ({
  statement: value,
  signer: bytesToHex(signingPublicKey(key)),
  signature: bytesToHex(sign(releaseBytes(value), key)),
});

const revoked = (revokedAt: string): SignedRevocation => {
  const revocation: Revocation = { version: 1, claim: 'revoked', plugin: DESK_PRODUCT, revokedAt };
  return {
    statement: revocation,
    signer: directory,
    signature: bytesToHex(sign(revocationBytes(revocation), DIRECTORY)),
  };
};

describe('a desk release, as the directory key lists it (ADR-21 §7; PLAN M62-4a)', () => {
  it('is believed when the directory key signed it and it is in its dates', () => {
    expect(releaseProblem(signed(statement()), [directory], [], NOW)).toBeNull();
  });

  it('is refused when another key signed it, or its bytes were changed after signing', () => {
    expect(releaseProblem(signed(statement(), STRANGER), [directory], [], NOW)).toBe('signer');
    const changed = { ...signed(statement()), statement: statement({ schema: 41 }) };
    expect(releaseProblem(changed, [directory], [], NOW)).toBe('signature');
  });

  it('is refused outside its dates, and once a revocation of its product is issued after it', () => {
    expect(releaseProblem(signed(statement()), [directory], [], Date.parse('2027-07-01'))).toBe(
      'expired',
    );
    expect(
      releaseProblem(signed(statement()), [directory], [revoked('2026-12-15T00:00:00.000Z')], NOW),
    ).toBe('revoked');
    // A revocation older than the release ends only the releases before it.
    expect(
      releaseProblem(signed(statement()), [directory], [revoked('2026-12-01T00:00:00.000Z')], NOW),
    ).toBeNull();
  });

  it('needs at least one platform, and a version and a schema in shape', () => {
    expect(releaseProblem(signed(statement({ platforms: {} })), [directory], [], NOW)).toBe(
      'shape',
    );
    expect(releaseProblem(signed(statement({ release: 'latest' })), [directory], [], NOW)).toBe(
      'shape',
    );
    expect(releaseProblem(signed(statement({ schema: -1 })), [directory], [], NOW)).toBe('shape');
  });

  it('is named by its digest, the same whatever order its fields were written in', () => {
    const value = statement();
    const { platforms, ...rest } = value;
    const reordered = JSON.parse(JSON.stringify({ platforms, ...rest })) as DeskRelease;
    expect(releaseDigest(signed(reordered))).toBe(releaseDigest(signed(value)));
    expect(releaseDigest(signed(value))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('travels as a code, read back as the same release, and nothing else reads as one', () => {
    const release = signed(statement());
    const code = encodeReleaseLink(release);
    expect(code.startsWith('tapp://release/1/')).toBe(true);
    expect(decodeReleaseLink(`  ${code}\n`)).toEqual(release);
    expect(decodeReleaseLink('tapp://plugin/1/abc')).toBeNull();
    expect(decodeReleaseLink('tapp://release/1/!!!')).toBeNull();
    expect(
      signedReleaseOf({ statement: { version: 1 }, signer: directory, signature: '' }),
    ).toBeNull();
  });

  it('matches an installer only by the size and sha256 it lists for that platform', () => {
    const value = statement();
    expect(installerMatches(value, 'windows-x86_64', INSTALLER)).toBe(true);
    expect(installerMatches(value, 'linux-x86_64', INSTALLER)).toBe(false);
    const other = INSTALLER.slice();
    other[0] = (other[0]! + 1) % 251;
    expect(installerMatches(value, 'windows-x86_64', other)).toBe(false);
    expect(installerMatches(value, 'windows-x86_64', INSTALLER.slice(1))).toBe(false);
  });
});
