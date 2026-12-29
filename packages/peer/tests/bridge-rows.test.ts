import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { bridgeInstanceSeed, signBridgeRow, verifyBridgeRow } from '../src/bridge-rows.ts';
import { bytesToHex, ed25519, isKind, registerImportShapes } from '../src/deps.ts';

/** A bridge's row, signed by the bridge and checked by the patient's phone (ADR-22 §3; PLAN M19-2). */

registerImportShapes('test-bridge-rows', {
  test_reading: z.strictObject({ value: z.number(), unit: z.string() }),
});

const bridgeSeed = new Uint8Array(32).fill(3);
const otherSeed = new Uint8Array(32).fill(4);
const BRIDGE = bytesToHex(ed25519.getPublicKey(bridgeSeed));
const PATIENT = 'b'.repeat(64);
const signer = { bridgeSeed, instance: 'estate-1' };
const header = {
  id: '01J0000000000000000000000B',
  kind: 'bridge:import' as const,
  deviceId: 'bridge-1',
  occurredAt: '2026-10-22T10:00:00+05:45',
  recordedAt: '2026-10-22T10:00:01+05:45',
};
const body = {
  refs: [{ role: 'origin', to: 'fhir:Observation/obs-1', kind: 'origin' as const }],
  as: 'test_reading',
  body: { value: 5.6, unit: '%' },
  foreign: {
    mediaType: 'application/fhir+json',
    text: '{"resourceType":"Observation","id":"obs-1"}',
  },
};
const paired = new Map([[BRIDGE, new Set(['bridge:import', 'bridge:receipt'])]]);

describe('a bridged row on the patient’s phone', () => {
  it('is kept when the paired bridge and its instance both signed it, for this patient', () => {
    const row = signBridgeRow(header, PATIENT, body, signer);
    const verified = verifyBridgeRow(row, paired, PATIENT);
    expect(verified).toMatchObject({
      payload: { bridge: BRIDGE, actor: { instance: 'estate-1' } },
    });
    const instanceKey = bytesToHex(
      ed25519.getPublicKey(bridgeInstanceSeed(bridgeSeed, 'estate-1')),
    );
    expect(verified).toMatchObject({ payload: { actor: { key: instanceKey } } });
  });

  it('is checked without the phone holding bridged rows', () => {
    expect(isKind('bridge:import')).toBe(false);
  });

  it('is refused from a bridge the patient did not pair with, or of a kind its entry does not permit', () => {
    const stranger = signBridgeRow(header, PATIENT, body, {
      bridgeSeed: otherSeed,
      instance: 'estate-1',
    });
    expect(verifyBridgeRow(stranger, paired, PATIENT)).toEqual({ refused: 'not_paired' });
    const message = signBridgeRow(
      { ...header, kind: 'bridge:message' },
      PATIENT,
      { refs: body.refs, text: 'Your sample was received.' },
      signer,
    );
    expect(verifyBridgeRow(message, paired, PATIENT)).toEqual({ refused: 'not_permitted' });
  });

  it('is refused when it is for another patient, or any signed field changed', () => {
    const row = signBridgeRow(header, PATIENT, body, signer);
    expect(verifyBridgeRow(row, paired, 'c'.repeat(64))).toEqual({ refused: 'other_patient' });
    const forged = JSON.parse(row.payload) as { body: { body: { value: number } } };
    forged.body.body.value = 9.9;
    expect(verifyBridgeRow({ ...row, payload: JSON.stringify(forged) }, paired, PATIENT)).toEqual({
      refused: 'signature',
    });
    expect(verifyBridgeRow({ ...row, id: '01J0000000000000000000000C' }, paired, PATIENT)).toEqual({
      refused: 'signature',
    });
  });

  it('is refused when the instance’s signature is not its own', () => {
    const row = signBridgeRow(header, PATIENT, body, signer);
    const swapped = JSON.parse(row.payload) as { actor: { key: string } };
    swapped.actor.key = bytesToHex(ed25519.getPublicKey(otherSeed));
    expect(verifyBridgeRow({ ...row, payload: JSON.stringify(swapped) }, paired, PATIENT)).toEqual({
      refused: 'signature',
    });
  });

  it('is refused when an unsigned column would act on the record', () => {
    const row = signBridgeRow(header, PATIENT, body, signer);
    expect(
      verifyBridgeRow({ ...row, targetId: '01J0000000000000000000000D' }, paired, PATIENT),
    ).toEqual({ refused: 'shape' });
    expect(verifyBridgeRow({ ...row, glucoseMgdl: 99 }, paired, PATIENT)).toEqual({
      refused: 'shape',
    });
  });

  it('is refused when it names no origin, or a clinic row is passed off as one', () => {
    expect(() => signBridgeRow(header, PATIENT, { ...body, refs: [] }, signer)).toThrow();
    const row = signBridgeRow(header, PATIENT, body, signer);
    expect(verifyBridgeRow({ ...row, kind: 'clinic:lab_result' }, paired, PATIENT)).toEqual({
      refused: 'not_bridge',
    });
  });
});
