import { describe, expect, it } from 'vitest';

import {
  CLINIC_INVITE_PREFIX,
  clinicEntryBytes,
  clinicEntryProblem,
  clinicGrant,
  decodeClinicInvite,
  encodeClinicInvite,
  type SignedClinicEntry,
} from '../src/clinic.ts';
import vectors from '../src/clinic-directory-vectors.json';
import { bytesToHex } from '../src/deps.ts';

/**
 * The patient's half of a clinic share: the grant, and the directory entry a phone checks before
 * it shows a clinic (ADR-20 §3; PLAN M13-D1).
 */
const cases = vectors.cases as unknown as (SignedClinicEntry & { bytes: string })[];
const DIRECTORY_KEY = cases[0]!.signer;
const DURING = Date.parse('2026-11-01T00:00:00Z');

describe('a clinic grant', () => {
  it('is the full view: a clinic reads values', () => {
    expect(clinicGrant('a'.repeat(64), { attachments: true })).toEqual({ peer: 'a'.repeat(64), view: 'full', attachments: true });
  });
});

describe('a clinic directory entry (PLAN M13-D1)', () => {
  it('signs the same bytes here as the operator’s tool does in Node', () => {
    for (const vector of cases) {
      expect(bytesToHex(clinicEntryBytes(vector.entry))).toBe(vector.bytes);
      expect(clinicEntryProblem(vector, [DIRECTORY_KEY], DURING)).toBeNull();
    }
  });

  it('is not believed from a key the app does not ship, or once anything in it changes', () => {
    const [signed] = cases;
    expect(clinicEntryProblem(signed!, ['f'.repeat(64)], DURING)).toBe('signer');
    expect(clinicEntryProblem({ ...signed!, entry: { ...signed!.entry, name: 'Another Clinic' } }, [DIRECTORY_KEY], DURING)).toBe('signature');
    // A substituted key: the same name and registration, somebody else's clinic key.
    expect(clinicEntryProblem({ ...signed!, entry: { ...signed!.entry, clinicKey: 'c'.repeat(64) } }, [DIRECTORY_KEY], DURING)).toBe('signature');
    // A tier the clinic granted itself.
    expect(
      clinicEntryProblem({ ...signed!, entry: { ...signed!.entry, tier: { name: 'free', activeLimit: null } } }, [DIRECTORY_KEY], DURING),
    ).toBe('signature');
  });

  it('is not believed before it starts or after it ends', () => {
    const [signed] = cases;
    expect(clinicEntryProblem(signed!, [DIRECTORY_KEY], Date.parse('2026-09-01T00:00:00Z'))).toBe('not_yet');
    expect(clinicEntryProblem(signed!, [DIRECTORY_KEY], Date.parse('2027-12-01T00:00:00Z'))).toBe('expired');
  });

  it('travels as a one-line invite, and a damaged one is refused', () => {
    for (const vector of cases) {
      const text = encodeClinicInvite({ signed: vector });
      expect(text.startsWith(CLINIC_INVITE_PREFIX)).toBe(true);
      expect(text).not.toMatch(/\s/);
      const decoded = decodeClinicInvite(text)!;
      expect(clinicEntryProblem(decoded.signed, [DIRECTORY_KEY], DURING)).toBeNull();
      expect(decoded.signed.entry).toEqual(vector.entry);
    }
    // A capitalised scheme still reads; a payload changed in case does not (base64url is exact).
    const text = encodeClinicInvite({ signed: cases[0]! });
    expect(decodeClinicInvite(`Tapp://${text.slice('tapp://'.length)}`)?.signed.entry).toEqual(cases[0]!.entry);
    expect(decodeClinicInvite(`TAPP://CLINIC/1/${text.slice(CLINIC_INVITE_PREFIX.length)}`)?.signed.entry).toEqual(cases[0]!.entry);
    expect(decodeClinicInvite(text.toUpperCase())).toBeNull();
    expect(decodeClinicInvite('tapp://pair/1/AAAA')).toBeNull();
    expect(decodeClinicInvite(`${CLINIC_INVITE_PREFIX}not-json`)).toBeNull();
  });

  it('carries the desk that shows it, unsigned, and drops a desk part that does not read (ADR-35 §1 as amended)', () => {
    const desk = { endpointId: 'ab'.repeat(32), addresses: ['192.168.1.20:41234', '[fe80::1]:41235'] };
    const text = encodeClinicInvite({ signed: cases[0]!, desk });
    expect(text).toContain('?desk=');
    const decoded = decodeClinicInvite(text)!;
    expect(decoded.desk).toEqual(desk);
    // The signed entry reads as before, and still verifies: the desk part is outside the signature.
    expect(clinicEntryProblem(decoded.signed, [DIRECTORY_KEY], DURING)).toBeNull();
    expect(decoded.signed.entry).toEqual(cases[0]!.entry);
    // A desk part that names a host, or no address, is dropped and the invite kept.
    const plain = encodeClinicInvite({ signed: cases[0]! });
    expect(decodeClinicInvite(`${plain}?desk=${'ab'.repeat(32)}/clinic.example:443`)?.desk).toBeUndefined();
    expect(decodeClinicInvite(`${plain}?desk=${'ab'.repeat(32)}/`)?.desk).toBeUndefined();
    expect(decodeClinicInvite(`${plain}?desk=${'ab'.repeat(32)}/`)?.signed.entry).toEqual(cases[0]!.entry);
    // An invite with no desk addresses writes no desk part.
    expect(encodeClinicInvite({ signed: cases[0]!, desk: { endpointId: 'ab'.repeat(32), addresses: [] } })).toBe(plain);
  });
});

describe('the second entry format: what the operator verified at install (PLAN M43-0)', () => {
  const second = cases.filter((vector) => vector.entry.version === 2);

  it('carries the provider type, the HFR code, the licence and the checks, and travels as an invite', () => {
    expect(second.map((vector) => vector.entry.version === 2 && vector.entry.providerType)).toEqual(['clinic', 'gym']);
    for (const vector of second) {
      const decoded = decodeClinicInvite(encodeClinicInvite({ signed: vector }));
      expect(decoded?.signed).toEqual({ signer: vector.signer, signature: vector.signature, entry: vector.entry });
      expect(clinicEntryProblem(decoded!.signed, [DIRECTORY_KEY], DURING)).toBeNull();
    }
    // A first-format entry still verifies and still travels.
    const first = cases.find((vector) => vector.entry.version === 1)!;
    expect(clinicEntryProblem(decodeClinicInvite(encodeClinicInvite({ signed: first }))!.signed, [DIRECTORY_KEY], DURING)).toBeNull();
  });

  it('refuses a pharmacy entry whose checks do not name the Pharmacy Council', () => {
    const clinic = second.find((vector) => vector.entry.version === 2 && vector.entry.providerType === 'clinic')!;
    const pharmacy = { ...clinic, entry: { ...clinic.entry, providerType: 'pharmacy', checks: ['registration', 'licence', 'council:nmc'] } } as SignedClinicEntry;
    expect(clinicEntryProblem(pharmacy, [DIRECTORY_KEY], DURING)).toBe('shape');
  });
});

describe('the sealed clinic invite (ADR-18 §4.6; PLAN M59-4)', () => {
  const signedFixture = (): SignedClinicEntry => {
    const { bytes: _bytes, ...signed } = cases[0]!;
    return signed;
  };
  const pairing = { commitment: 'c1'.repeat(16), secret: '5e'.repeat(16) };

  it('carries the desk’s commitment and secret beside its addresses, and reads them back', () => {
    const signed = signedFixture();
    const desk = { endpointId: 'd1'.repeat(32), addresses: ['192.0.2.20:7777'] };
    const both = encodeClinicInvite({ signed, desk, pairing });
    expect(both).toMatch(/\?desk=.+&pair=(c1){16}\.(5e){16}$/);
    expect(decodeClinicInvite(both)).toEqual({ signed, desk, pairing });
    const alone = encodeClinicInvite({ signed, pairing });
    expect(decodeClinicInvite(alone)).toEqual({ signed, pairing });
  });

  it('drops a pairing part that does not read, and keeps the rest', () => {
    const signed = signedFixture();
    const text = `${encodeClinicInvite({ signed })}?pair=nothex.5e5e`;
    expect(decodeClinicInvite(text)).toEqual({ signed });
    expect(() => encodeClinicInvite({ signed, pairing: { commitment: 'xx', secret: '00' } })).toThrow(TypeError);
  });

  it('still reads an invite with the desk’s part alone, as before', () => {
    const signed = signedFixture();
    const desk = { endpointId: 'd1'.repeat(32), addresses: ['192.0.2.20:7777'] };
    expect(decodeClinicInvite(encodeClinicInvite({ signed, desk }))).toEqual({ signed, desk });
  });
});
