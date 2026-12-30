import { describe, expect, it } from 'vitest';

import {
  grantsRedistribution,
  licensedClinicAssertion,
  signAssertion,
  vettedAssertion,
  verifyAssertion,
} from '../src/assertions.ts';
import type { SignedClinicEntry } from '../src/clinic.ts';
import { bytesToHex, CLAIM_SIGNERS, ed25519 } from '../src/deps.ts';
import type { SyncEntry } from '../src/messages.ts';

/** An assertion, signed by one unit and checked by another (ADR-23 §5; PLAN M20-4). */

const clinicSeed = new Uint8Array(32).fill(7);
const otherSeed = new Uint8Array(32).fill(8);
const CLINIC = bytesToHex(ed25519.getPublicKey(clinicSeed));
const PATIENT = 'b'.repeat(64);
const SOMEONE_ELSE = 'e'.repeat(64);
const NOW = Date.parse('2026-10-21T12:00:00+05:45');
const header = {
  id: '01J0000000000000000000000B',
  deviceId: 'clinic-device-a',
  occurredAt: '2026-10-21T10:00:00+05:45',
  recordedAt: '2026-10-21T10:00:00+05:45',
};
const paired = (subject = PATIENT) => ({
  claim: 'paired_with' as const,
  refs: [{ role: 'subject', to: subject, kind: 'key' as const }],
  validFrom: '2026-10-21T10:00:00+05:45',
});
const asPatient = { receiver: PATIENT, clinics: [CLINIC], now: NOW };

describe('an assertion on the receiving phone', () => {
  it('is kept when its signer signed it and a clinic says only that it paired with this patient', () => {
    const verified = verifyAssertion(signAssertion(header, paired(), clinicSeed), asPatient);
    expect(verified).toMatchObject({
      payload: { signer: CLINIC, assertion: { claim: 'paired_with' } },
    });
  });

  it('is refused when any signed field changed', () => {
    const row = signAssertion(header, paired(), clinicSeed);
    const forged = JSON.parse(row.payload) as { assertion: { validFrom: string } };
    forged.assertion.validFrom = '2026-10-20T10:00:00+05:45';
    expect(verifyAssertion({ ...row, payload: JSON.stringify(forged) }, asPatient)).toEqual({
      refused: 'signature',
    });
    expect(verifyAssertion({ ...row, id: '01J0000000000000000000000C' }, asPatient)).toEqual({
      refused: 'signature',
    });
  });

  it('is refused from a clinic about another patient, or claiming anything but paired_with', () => {
    expect(
      verifyAssertion(signAssertion(header, paired(SOMEONE_ELSE), clinicSeed), asPatient),
    ).toEqual({ refused: 'other_patient' });
    const licensed = { ...paired(), claim: 'licensed_clinic' as const };
    expect(verifyAssertion(signAssertion(header, licensed, clinicSeed), asPatient)).toEqual({
      refused: 'clinic_claim',
    });
  });

  it('holds a signer that is not a paired clinic to its signature and dates only', () => {
    const someone = bytesToHex(ed25519.getPublicKey(otherSeed));
    const verified = verifyAssertion(
      signAssertion(header, paired(SOMEONE_ELSE), otherSeed),
      asPatient,
    );
    expect(verified).toMatchObject({ payload: { signer: someone } });
  });

  it('is refused outside its window', () => {
    const expired = { ...paired(), validUntil: '2026-10-21T11:00:00+05:45' };
    expect(verifyAssertion(signAssertion(header, expired, clinicSeed), asPatient)).toEqual({
      refused: 'expired',
    });
    const later = { ...paired(), validFrom: '2026-10-30T10:00:00+05:45' };
    expect(verifyAssertion(signAssertion(header, later, clinicSeed), asPatient)).toEqual({
      refused: 'not_yet',
    });
  });

  it('is refused when it is not one, or does not parse', () => {
    const row = signAssertion(header, paired(), clinicSeed);
    expect(verifyAssertion({ ...row, kind: 'grant' } as SyncEntry, asPatient)).toEqual({
      refused: 'not_assert',
    });
    expect(verifyAssertion({ ...row, payload: '{' }, asPatient)).toEqual({ refused: 'shape' });
  });
});

describe('the shape refuses a number', () => {
  it('has no field a score could be written into', () => {
    const row = signAssertion(header, paired(), clinicSeed);
    const withScore = JSON.parse(row.payload) as { assertion: Record<string, unknown> };
    withScore.assertion.score = 0.9;
    expect(verifyAssertion({ ...row, payload: JSON.stringify(withScore) }, asPatient)).toEqual({
      refused: 'shape',
    });
    expect(() =>
      signAssertion(header, { ...paired(), claim: 'trust_score' as never }, clinicSeed),
    ).toThrow();
    expect(() => signAssertion(header, { ...paired(), refs: [] }, clinicSeed)).toThrow();
  });
});

describe('the directory entry, read as the first assertion', () => {
  it('says licensed_clinic about the clinic key, signed by the directory key, between the entry’s dates', () => {
    const signed: SignedClinicEntry = {
      entry: {
        version: 1,
        clinicKey: CLINIC,
        name: 'Example Clinic',
        registration: 'R-1',
        tier: { name: 'free', activeLimit: 100 },
        backupWindowDays: 30,
        issuedAt: '2026-10-01T00:00:00Z',
        expiresAt: '2027-10-01T00:00:00Z',
      },
      signer: 'd'.repeat(64),
      signature: 'f'.repeat(128),
    };
    expect(licensedClinicAssertion(signed)).toEqual({
      signer: 'd'.repeat(64),
      assertion: {
        claim: 'licensed_clinic',
        refs: [{ role: 'subject', to: CLINIC, kind: 'key' }],
        validFrom: '2026-10-01T00:00:00Z',
        validUntil: '2027-10-01T00:00:00Z',
      },
    });
  });
});

/** The public posts app's vetting (ADR-25 §3, Accepted 2026-10-30; PLAN M23). */
describe('a vetting', () => {
  const operatorSeed = new Uint8Array(32).fill(9);
  const OPERATOR = bytesToHex(ed25519.getPublicKey(operatorSeed));
  const MEMBER = 'c'.repeat(64);
  // A reader who believes the operator's directory key, as `vettingOf` is told which it believes.
  const asReader = { receiver: SOMEONE_ELSE, clinics: [], now: NOW, directory: [OPERATOR] };
  const vetting = (redistribution?: boolean) =>
    signAssertion(
      header,
      vettedAssertion({
        subject: MEMBER,
        validFrom: '2026-10-21T10:00:00+05:45',
        ...(redistribution === undefined ? {} : { redistribution }),
      }),
      operatorSeed,
    );

  it('verifies from the operator, and grants redistribution only when it says so', () => {
    const granted = verifyAssertion(vetting(true), asReader);
    expect('payload' in granted && granted.payload.assertion).toMatchObject({
      claim: 'vetted_by',
      licences: ['redistribution'],
    });
    expect('payload' in granted && grantsRedistribution(granted.payload, MEMBER, [OPERATOR])).toBe(
      true,
    );
    const plain = verifyAssertion(vetting(), asReader);
    expect('payload' in plain && 'licences' in plain.payload.assertion).toBe(false);
    expect('payload' in plain && grantsRedistribution(plain.payload, MEMBER, [OPERATOR])).toBe(
      false,
    );
  });

  it('grants nothing from a key the reader does not believe, or about someone else', () => {
    const granted = verifyAssertion(vetting(true), asReader);
    if (!('payload' in granted)) throw new Error('refused');
    expect(grantsRedistribution(granted.payload, MEMBER, [SOMEONE_ELSE])).toBe(false);
    expect(grantsRedistribution(granted.payload, SOMEONE_ELSE, [OPERATOR])).toBe(false);
  });

  it('is never a clinic’s to sign, and no other claim carries a licence', () => {
    const fromClinic = signAssertion(
      header,
      vettedAssertion({ subject: PATIENT, validFrom: '2026-10-21T10:00:00+05:45' }),
      clinicSeed,
    );
    expect(verifyAssertion(fromClinic, asPatient)).toEqual({ refused: 'clinic_claim' });
    expect(() =>
      signAssertion(header, { ...paired(), licences: ['redistribution'] }, operatorSeed),
    ).toThrow();
  });
});

// PLAN M50-5 (ADR-23 §5 as amended 2026-11-06): claims have signers. Generated over every claim the
// table names and seeded keys: a claim about its own signer never counts, but `same_as`, even from a
// key the receiver believes as directory and operator alike; and a directory's or an operator's claim
// counts only from a key the receiver names as one.
describe('the signer table', () => {
  let seed = 0x2545f491;
  const nextSeed = () => {
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      out[i] = seed & 0xff;
    }
    return out;
  };
  const about = (claim: keyof typeof CLAIM_SIGNERS, subject: string) => ({
    claim,
    refs: [
      { role: 'subject' as const, to: subject, kind: 'key' as const },
      // A naming is for one family (PLAN S4b).
      ...(claim === 'named_as'
        ? [{ role: 'peer' as const, to: 'e'.repeat(64), kind: 'key' as const }]
        : []),
    ],
    validFrom: '2026-10-21T10:00:00+05:45',
    // A sink is appointed for one purpose (ADR-27 §4, rule 2; PLAN M28-1).
    ...(claim === 'sink_for' ? { purpose: 'security' as const } : {}),
    ...(claim === 'named_as' ? { name: 'Ram' } : {}),
    // An agent's grant has areas and an end date (ADR-49 §4).
    ...(claim === 'agent_for'
      ? { areas: ['draft'], validUntil: '2026-11-21T10:00:00+05:45' }
      : {}),
  });

  it('counts no claim about its own signer but same_as and named_as', () => {
    let checked = 0;
    for (const claim of Object.keys(CLAIM_SIGNERS) as (keyof typeof CLAIM_SIGNERS)[]) {
      for (let round = 0; round < 20; round += 1) {
        const signerSeed = nextSeed();
        const signer = bytesToHex(ed25519.getPublicKey(signerSeed));
        const believing = {
          receiver: 'f'.repeat(64),
          clinics: [],
          now: NOW,
          directory: [signer],
          operators: [signer],
        };
        const verdict = verifyAssertion(
          signAssertion(header, about(claim, signer), signerSeed),
          believing,
        );
        if (CLAIM_SIGNERS[claim].aboutItself) expect('payload' in verdict).toBe(true);
        else expect(verdict).toEqual({ refused: 'self_signed' });
        checked += 1;
      }
    }
    expect(checked).toBe(Object.keys(CLAIM_SIGNERS).length * 20);
  });

  it('counts a directory’s or an operator’s claim only from a key the receiver names as one', () => {
    const signerSeed = nextSeed();
    const signer = bytesToHex(ed25519.getPublicKey(signerSeed));
    const subject = 'e'.repeat(64);
    for (const claim of Object.keys(CLAIM_SIGNERS) as (keyof typeof CLAIM_SIGNERS)[]) {
      const row = signAssertion(header, about(claim, subject), signerSeed);
      const stranger = verifyAssertion(row, { receiver: subject, clinics: [], now: NOW });
      const believed = verifyAssertion(row, {
        receiver: subject,
        clinics: [],
        now: NOW,
        directory: [signer],
        operators: [signer],
      });
      // A naming about anyone but its signer counts from nobody (PLAN S4b).
      if (claim === 'named_as') {
        expect(believed).toEqual({ refused: 'named_other' });
        continue;
      }
      expect('payload' in believed, claim).toBe(true);
      expect('payload' in stranger, claim).toBe(CLAIM_SIGNERS[claim].signer === 'unit');
    }
  });
});

describe('a family member’s own name (ADR-24 §2 call 7; PLAN S4b)', () => {
  const memberSeed = new Uint8Array(32).fill(7);
  const member = bytesToHex(ed25519.getPublicKey(memberSeed));
  const family = 'e'.repeat(64);
  const reader = { receiver: 'f'.repeat(64), clinics: [], now: NOW };
  const naming = (name: string, subject = member) => ({
    claim: 'named_as' as const,
    refs: [
      { role: 'subject' as const, to: subject, kind: 'key' as const },
      { role: 'peer' as const, to: family, kind: 'key' as const },
    ],
    validFrom: '2026-10-21T10:00:00+05:45',
    name,
  });

  it('counts when the member signs it about themselves, and an empty name clears it', () => {
    for (const name of ['Ram', 'राम', '']) {
      const verdict = verifyAssertion(signAssertion(header, naming(name), memberSeed), reader);
      expect('payload' in verdict && verdict.payload.assertion.name).toBe(name);
    }
  });

  it('never names someone else, from any key', () => {
    expect(
      verifyAssertion(signAssertion(header, naming('Ram', family), memberSeed), reader),
    ).toEqual({ refused: 'named_other' });
  });

  it('is one short line, for one family, and no other claim carries a name', () => {
    const shape = (assertion: object) => {
      try {
        return verifyAssertion(signAssertion(header, assertion as never, memberSeed), reader);
      } catch {
        return { refused: 'shape' };
      }
    };
    expect(shape(naming('Ram\nSita'))).toEqual({ refused: 'shape' });
    expect(shape(naming(' Ram'))).toEqual({ refused: 'shape' });
    expect(shape(naming('x'.repeat(65)))).toEqual({ refused: 'shape' });
    expect('payload' in shape(naming('x'.repeat(64)))).toBe(true);
    const { name: _name, ...nameless } = naming('Ram');
    expect(shape(nameless)).toEqual({ refused: 'shape' });
    expect(shape({ ...naming('Ram'), refs: naming('Ram').refs.slice(0, 1) })).toEqual({
      refused: 'shape',
    });
    expect(
      shape({
        claim: 'paired_with',
        refs: [{ role: 'subject', to: family, kind: 'key' }],
        validFrom: '2026-10-21T10:00:00+05:45',
        name: 'Ram',
      }),
    ).toEqual({ refused: 'shape' });
  });
});
