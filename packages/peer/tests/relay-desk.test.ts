import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../src/deps.ts';
import { clinicEntryBytes, type ClinicDirectoryEntryV1, type SignedClinicEntry } from '../src/clinic.ts';
import { relayDeskBytes, relayDeskToken } from '../src/relay-desk.ts';
import vectors from '../src/relay-desk-vector.json';

/**
 * The desk's relay token (ADR-35 §11; PLAN M51-16). The vector in `relay-desk-vector.json` is the one
 * `packages/peer-relay/src/desk.rs` checks too, so the two sides cannot drift.
 */
const directorySeed = new Uint8Array(32).fill(5);
const clinicSeed = new Uint8Array(32).fill(7);

function signedEntry(): SignedClinicEntry {
  const entry: ClinicDirectoryEntryV1 = {
    version: 1,
    clinicKey: bytesToHex(ed25519.getPublicKey(clinicSeed)),
    name: 'Example Clinic D',
    registration: 'TEST-0004',
    tier: { name: 'free', activeLimit: 10 },
    backupWindowDays: 30,
    issuedAt: '2026-10-01T00:00:00.000Z',
    expiresAt: '2099-12-31T00:00:00.000Z',
  };
  return { entry, signer: bytesToHex(ed25519.getPublicKey(directorySeed)), signature: bytesToHex(ed25519.sign(clinicEntryBytes(entry), directorySeed)) };
}

describe('a desk’s relay token (PLAN M51-16)', () => {
  it('is the shared vector', () => {
    expect(relayDeskToken(clinicSeed, vectors.endpointId, signedEntry())).toBe(vectors.token);
    expect(vectors.directoryKey).toBe(bytesToHex(ed25519.getPublicKey(directorySeed)));
    expect(vectors.clinicKey).toBe(bytesToHex(ed25519.getPublicKey(clinicSeed)));
  });

  it('carries the operator’s signature over the entry, and the clinic key’s over the endpoint', () => {
    const [version, entry, signer, signature, proof] = vectors.token.split('.');
    expect(version).toBe('d1');
    const bytes = Uint8Array.from(atob(entry!.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
    expect(new TextDecoder().decode(bytes).startsWith('tapp-clinic-directory/v1\n')).toBe(true);
    expect(ed25519.verify(Uint8Array.from(Buffer.from(signature!, 'hex')), bytes, Uint8Array.from(Buffer.from(signer!, 'hex')))).toBe(true);
    expect(ed25519.verify(Uint8Array.from(Buffer.from(proof!, 'hex')), relayDeskBytes(vectors.endpointId), ed25519.getPublicKey(clinicSeed))).toBe(true);
  });

  it('is refused for another clinic’s entry or an endpoint that is not one', () => {
    expect(() => relayDeskToken(new Uint8Array(32).fill(8), vectors.endpointId, signedEntry())).toThrow();
    expect(() => relayDeskToken(clinicSeed, 'not-an-endpoint', signedEntry())).toThrow();
  });
});
