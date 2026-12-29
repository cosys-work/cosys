import { describe, expect, it } from 'vitest';

import {
  bridgeEntryBytes,
  bridgeEntryProblem,
  bridgeOfAssertion,
  pairedBridges,
  type BridgeDirectoryEntry,
  type SignedBridgeEntry,
  decodeBridgeInvite,
  encodeBridgeInvite,
} from '../src/bridge-directory.ts';
import vectors from '../src/bridge-directory-vectors.json';
import { signBridgeRow, verifyBridgeRow } from '../src/bridge-rows.ts';
import { assertionSchema, bytesToHex, ed25519, registerImportShapes } from '../src/deps.ts';
import { z } from 'zod';

/** Pairing a bridge: the operator's signed entry, checked offline on the phone (ADR-22 §6; PLAN M19-3). */

const cases = vectors.cases as unknown as (SignedBridgeEntry & { bytes: string })[];
const DURING = Date.parse('2026-11-01T00:00:00Z');
const directorySeed = new Uint8Array(32).fill(6);
const DIRECTORY = bytesToHex(ed25519.getPublicKey(directorySeed));

const signEntry = (entry: BridgeDirectoryEntry): SignedBridgeEntry => ({
  entry,
  signer: DIRECTORY,
  signature: bytesToHex(ed25519.sign(bridgeEntryBytes(entry), directorySeed)),
});

describe('a bridge’s directory entry', () => {
  it('has the vectors’ bytes and verifies against the directory key, and nothing else', () => {
    for (const vector of cases) {
      expect(bytesToHex(bridgeEntryBytes(vector.entry))).toBe(vector.bytes);
      expect(vector.signer).toBe(DIRECTORY);
      expect(bridgeEntryProblem(vector, [DIRECTORY], DURING)).toBeNull();
      expect(bridgeEntryProblem(vector, ['f'.repeat(64)], DURING)).toBe('signer');
    }
  });

  it('is refused when a field changed, before its dates, after them, or over too long a window', () => {
    const [vector] = cases;
    expect(
      bridgeEntryProblem(
        { ...vector!, entry: { ...vector!.entry, kinds: ['bridge:import', 'bridge:message'] } },
        [DIRECTORY],
        DURING,
      ),
    ).toBe('signature');
    expect(bridgeEntryProblem(vector!, [DIRECTORY], Date.parse('2026-09-01T00:00:00Z'))).toBe(
      'not_yet',
    );
    expect(bridgeEntryProblem(vector!, [DIRECTORY], Date.parse('2027-12-01T00:00:00Z'))).toBe(
      'expired',
    );
    const long = signEntry({ ...vector!.entry, expiresAt: '2028-01-01T00:00:00.000Z' });
    expect(bridgeEntryProblem(long, [DIRECTORY], DURING)).toBe('too_long');
    const unknown = signEntry({ ...vector!.entry, protocols: ['gopher' as never] });
    expect(bridgeEntryProblem(unknown, [DIRECTORY], DURING)).toBe('shape');
  });

  it('reads as the operator saying bridge_of, naming the clinic that runs it when one does', () => {
    const [byOperator, byClinic] = cases;
    const operator = bridgeOfAssertion(byOperator!);
    expect(assertionSchema.safeParse(operator.assertion).success).toBe(true);
    expect(operator.assertion.refs).toEqual([
      { role: 'subject', to: byOperator!.entry.bridgeKey, kind: 'key' },
    ]);
    const clinic = bridgeOfAssertion(byClinic!);
    expect(clinic.assertion.refs).toContainEqual({
      role: 'operator',
      to: byClinic!.entry.clinicKey,
      kind: 'key',
    });
    expect(JSON.stringify(clinic)).not.toMatch(/score|rank|weight/);
  });
});

describe('a paired bridge on the phone', () => {
  registerImportShapes('test-bridge-directory', {
    test_reading: z.strictObject({ value: z.number() }),
  });
  const bridgeSeed = new Uint8Array(32).fill(9);
  const BRIDGE = bytesToHex(ed25519.getPublicKey(bridgeSeed));
  const PATIENT = 'b'.repeat(64);
  const entry = signEntry({ ...cases[0]!.entry, bridgeKey: BRIDGE, kinds: ['bridge:import'] });
  const row = (kind: 'bridge:import' | 'bridge:message', body: object) =>
    signBridgeRow(
      {
        id: '01J0000000000000000000000B',
        kind,
        deviceId: 'bridge-1',
        occurredAt: '2026-10-22T10:00:00+05:45',
        recordedAt: '2026-10-22T10:00:00+05:45',
      },
      PATIENT,
      body as never,
      { bridgeSeed, instance: 'estate-1' },
    );
  const origin = [{ role: 'origin', to: 'csv:lab/row-1', kind: 'origin' as const }];

  it('writes only the kinds its entry permits, while the entry holds', () => {
    const paired = pairedBridges([entry], [DIRECTORY], DURING);
    const imported = row('bridge:import', {
      refs: origin,
      as: 'test_reading',
      body: { value: 1 },
      foreign: { mediaType: 'text/csv', text: 'a,1' },
    });
    expect(verifyBridgeRow(imported, paired, PATIENT)).toHaveProperty('payload');
    const message = row('bridge:message', { refs: origin, text: 'Received.' });
    expect(verifyBridgeRow(message, paired, PATIENT)).toEqual({ refused: 'not_permitted' });
  });

  it('stops being paired when its entry lapses or its signer is no longer trusted', () => {
    expect(pairedBridges([entry], [DIRECTORY], Date.parse('2027-12-01T00:00:00Z')).size).toBe(0);
    expect(pairedBridges([entry], ['f'.repeat(64)], DURING).size).toBe(0);
  });
});

describe('a bridge’s invite on a lab report', () => {
  const signed = cases[0]!;
  const invite = { signed, subject: 'csv:lab-a/17', code: '0123456789abcdef0123456789abcdef' };

  it('reads back what was printed, whatever the case of its prefix', () => {
    const text = encodeBridgeInvite(invite);
    expect(text.startsWith('tapp://bridge/1/')).toBe(true);
    expect(decodeBridgeInvite(text)).toEqual(invite);
    expect(decodeBridgeInvite(text.replace('tapp://', 'Tapp://'))).toEqual(invite);
  });

  it('is nothing when it is not one, or carries no proper code', () => {
    expect(decodeBridgeInvite('tapp://clinic/1/abc')).toBeNull();
    expect(decodeBridgeInvite('tapp://bridge/1/!!!')).toBeNull();
    expect(() => encodeBridgeInvite({ ...invite, code: '17' })).toThrow();
  });
});
