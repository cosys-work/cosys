import { describe, expect, it } from 'vitest';

import {
  CLINIC_REVOKED_PREFIX,
  clinicRevokedBytes,
  clinicRevokedProblem,
  decodeClinicRevokedLink,
  encodeClinicRevokedLink,
  endedClinics,
  signedClinicRevokedOf,
  type SignedClinicRevoked,
} from '../src/clinic-revocation.ts';
import vectors from '../src/clinic-directory-vectors.json';
import { bytesToHex } from '../src/deps.ts';

/**
 * A clinic's listing, ended by the directory key (ADR-20 open question 1, C3). The vectors were
 * signed by the operator's tool in Node, so these hold the phone's
 * half to the same bytes, the same signature and the same link.
 */
const revoked = vectors.revoked as unknown as (SignedClinicRevoked & {
  bytes: string;
  link: string;
})[];
const DIRECTORY_KEY = vectors.cases[0]!.signer;
const strip = ({ statement, signer, signature }: SignedClinicRevoked): SignedClinicRevoked => ({
  statement,
  signer,
  signature,
});

describe('a clinic revocation', () => {
  it('signs the same bytes here as the operator’s tool does in Node, and verifies', () => {
    for (const vector of revoked) {
      expect(bytesToHex(clinicRevokedBytes(vector.statement))).toBe(vector.bytes);
      expect(clinicRevokedProblem(vector, [DIRECTORY_KEY])).toBeNull();
    }
  });

  it('is not believed from a key the app does not pin, or once anything in it changes', () => {
    const [signed] = revoked;
    expect(clinicRevokedProblem(signed!, ['f'.repeat(64)])).toBe('signer');
    expect(
      clinicRevokedProblem(
        { ...signed!, statement: { ...signed!.statement, clinicKey: 'c'.repeat(64) } },
        [DIRECTORY_KEY],
      ),
    ).toBe('signature');
    expect(
      clinicRevokedProblem(
        { ...signed!, statement: { ...signed!.statement, revokedAt: '2027-01-01T00:00:00.000Z' } },
        [DIRECTORY_KEY],
      ),
    ).toBe('signature');
    expect(clinicRevokedProblem({ ...signed!, signature: 'zz' }, [DIRECTORY_KEY])).toBe(
      'signature',
    );
    expect(
      clinicRevokedProblem(
        { ...signed!, statement: { ...signed!.statement, clinicKey: 'not hex' } },
        [DIRECTORY_KEY],
      ),
    ).toBe('shape');
  });

  it('reads as a link the operator’s tool printed, whatever the case of the prefix', () => {
    for (const vector of revoked) {
      expect(encodeClinicRevokedLink(strip(vector))).toBe(vector.link);
      expect(decodeClinicRevokedLink(vector.link)).toEqual(strip(vector));
    }
    const link = revoked[0]!.link;
    expect(
      decodeClinicRevokedLink(
        `  Tapp://Clinic-Revoked/1/${link.slice(CLINIC_REVOKED_PREFIX.length)}\n`,
      ),
    ).toEqual(strip(revoked[0]!));
    expect(decodeClinicRevokedLink('tapp://clinic/1/AAAA')).toBeNull();
    expect(decodeClinicRevokedLink(`${CLINIC_REVOKED_PREFIX}not-json`)).toBeNull();
  });

  it('takes its shape from anything, and nothing that is not one', () => {
    expect(signedClinicRevokedOf(JSON.parse(JSON.stringify(strip(revoked[0]!))))).toEqual(
      strip(revoked[0]!),
    );
    expect(signedClinicRevokedOf(null)).toBeNull();
    expect(
      signedClinicRevokedOf({ statement: { version: 1, claim: 'licensed_clinic' } }),
    ).toBeNull();
    expect(signedClinicRevokedOf(vectors.cases[0])).toBeNull();
  });

  it('ends a clinic from its revocation’s moment, and not before', () => {
    const [first, second] = revoked;
    const keys = [DIRECTORY_KEY];
    expect(endedClinics([first!, second!], keys, Date.parse('2026-11-01T23:59:59Z')).size).toBe(0);
    const between = endedClinics([first!, second!], keys, Date.parse('2026-11-15T00:00:00Z'));
    expect([...between]).toEqual([[first!.statement.clinicKey, first!.statement.revokedAt]]);
    expect(endedClinics([first!, second!], keys, Date.parse('2027-01-01T00:00:00Z')).size).toBe(2);
    // One that does not verify ends nothing.
    expect(endedClinics([first!], ['f'.repeat(64)], Date.parse('2027-01-01T00:00:00Z')).size).toBe(
      0,
    );
  });
});
