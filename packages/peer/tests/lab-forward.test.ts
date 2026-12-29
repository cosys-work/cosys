import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { makeEntries } from './fixtures.ts';
import { bridgeEntryBytes, type BridgeDirectoryEntry, type SignedBridgeEntry } from '../src/bridge-directory.ts';
import vectors from '../src/bridge-directory-vectors.json';
import { signBridgeRow } from '../src/bridge-rows.ts';
import {
  BRIDGE_KIND_SPECS,
  BRIDGE_MODALITY,
  bytesToHex,
  ed25519,
  FULL_VIEW,
  registerImportShapes,
  registerKinds,
} from '../src/deps.ts';
import { createErasureRequest, honourErasure, readErasureReceipt } from '../src/erasure.ts';
import { createGrant, resolveGrantState, viewForState, type GrantPayload } from '../src/grants.ts';
import { identityFromSeed } from '../src/identity.ts';
import { checkForwardedImport, labForwardRoute } from '../src/lab-forward.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import type { SyncEntry } from '../src/messages.ts';
import { admitAny, runSession } from '../src/session.ts';
import { applyRevocation, createRevocation } from '../src/revocation.ts';
import { createMemoryStore } from '../src/store.ts';
import type { PeerStream } from '../src/transport.ts';

/**
 * Lab results through the patient (PLAN M27-2): the lab writes to the phone, the phone forwards
 * the row whole to a clinic it shares lab results with, and the clinic checks who wrote it.
 * Driven over the loopback, the way a share runs, so the entry beside the row is seen to travel.
 */

// The phone holds bridged rows (`bridge-kinds.ts`), and so does the clinic that checks them.
registerKinds(BRIDGE_MODALITY, BRIDGE_KIND_SPECS);
// `test_analyte` stands for a lab result, as the health modality's `lab_analyte` does; `test_other`
// stands for nothing.
registerImportShapes(
  'test-lab-forward',
  {
    test_analyte: z.strictObject({ value: z.number(), unit: z.string() }),
    test_other: z.strictObject({ value: z.number() }),
  },
  { test_analyte: 'lab_result' },
);

const DURING = Date.parse('2026-11-01T00:00:00Z');
const directorySeed = new Uint8Array(32).fill(6);
const DIRECTORY = bytesToHex(ed25519.getPublicKey(directorySeed));
const bridgeSeed = new Uint8Array(32).fill(9);
const BRIDGE = bytesToHex(ed25519.getPublicKey(bridgeSeed));

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const clinic = identityFromSeed('device-clinic', new Uint8Array(32).fill(2));
const PATIENT = bytesToHex(patient.publicKey);
const CLINIC = bytesToHex(clinic.publicKey);

const signEntry = (entry: BridgeDirectoryEntry): SignedBridgeEntry => ({
  entry,
  signer: DIRECTORY,
  signature: bytesToHex(ed25519.sign(bridgeEntryBytes(entry), directorySeed)),
});
const base = (vectors.cases[0] as unknown as SignedBridgeEntry).entry;
const ENTRY = signEntry({ ...base, bridgeKey: BRIDGE, kinds: ['bridge:import'] });

/** A lab abroad: its import, signed by the bridge for this patient. */
function imported(id: string, as = 'test_analyte', occurredAt = '2026-10-22T10:00:00+05:45'): SyncEntry {
  return signBridgeRow(
    { id, kind: 'bridge:import', deviceId: 'bridge-1', occurredAt, recordedAt: occurredAt },
    PATIENT,
    {
      refs: [{ role: 'origin', to: `csv:lab-abroad/${id}`, kind: 'origin' }],
      as,
      body: as === 'test_analyte' ? { value: 6.1, unit: '%' } : { value: 1 },
      foreign: { mediaType: 'text/csv', text: 'HbA1c,6.1,%' },
    } as never,
    { bridgeSeed, instance: 'abroad-1' },
  );
}

const options = (overrides: Partial<Parameters<typeof labForwardRoute>[1]> = {}) => ({
  patient: PATIENT,
  entries: [ENTRY],
  trusted: [DIRECTORY],
  shapes: ['test_analyte'],
  carries: 'lab_result',
  now: DURING,
  ...overrides,
});

function grantFor(payload: Partial<GrantPayload>) {
  const grant = createGrant(patient, { peer: CLINIC, view: 'full', attachments: false, ...payload } as GrantPayload, DURING - 86_400_000);
  const state = resolveGrantState([grant], clinic.publicKey, true);
  return { grant, view: viewForState(state)! };
}

/** One session from the patient to the clinic; the clinic admits with `admit`, as its node does. */
async function share(rows: SyncEntry[], view: ReturnType<typeof labForwardRoute>, admit?: (row: SyncEntry, entries: readonly unknown[]) => boolean) {
  const mine = createMemoryStore(rows);
  const theirs = createMemoryStore();
  const network = createLoopbackNetwork();
  const left = network.join(patient.publicKey);
  const right = network.join(clinic.publicKey);
  const incoming = right.accept()[Symbol.asyncIterator]();
  const dialled = await left.connect(clinic.publicKey);
  const answered = (await incoming.next()).value as PeerStream;
  await Promise.all([
    runSession(dialled, { identity: patient, store: mine, view, isInitiator: true, authors: true, admit: admitAny }),
    runSession(answered, { identity: clinic, store: theirs, view: FULL_VIEW, isInitiator: false, authors: true, admit: admitAny, ...(admit ? { admit } : {}) }),
  ]);
  return [...theirs.rows.values()];
}

describe('a lab’s import, forwarded by the phone', () => {
  it('reaches a clinic whose grant carries lab results, byte for byte, with the entry beside it', async () => {
    const row = imported('01J0000000000000000000000B');
    const { grant, view } = grantFor({ kinds: ['lab_result'] });
    const seen: unknown[][] = [];
    const arrived = await share([row, grant], labForwardRoute(view, options()), (got, entries) => {
      seen.push([...entries]);
      return checkForwardedImport(got, entries, { patient: PATIENT, trusted: [DIRECTORY], shapes: ['test_analyte'], now: DURING }).ok;
    });
    expect(arrived).toEqual([row]);
    expect(seen).toEqual([[ENTRY]]);
  });

  it('goes nowhere under a view not wrapped in the route, as a caregiver’s is', async () => {
    const row = imported('01J0000000000000000000000B');
    const { grant, view } = grantFor({ kinds: ['lab_result'] });
    expect(await share([row, grant], view)).toEqual([]);
  });

  it('is not forwarded when the grant leaves lab results out, or its period excludes the date', async () => {
    const row = imported('01J0000000000000000000000B');
    const glucoseOnly = grantFor({ kinds: ['glucose'] });
    expect(await share([row, glucoseOnly.grant], labForwardRoute(glucoseOnly.view, options()))).toEqual([]);
    const later = grantFor({ kinds: ['lab_result'], from: '2026-10-25T00:00:00Z' });
    expect(await share([row, later.grant], labForwardRoute(later.view, options()))).toEqual([]);
  });

  it('is not forwarded from a bridge whose entry lapsed, nor an import of another shape', async () => {
    const { grant, view } = grantFor({ kinds: ['lab_result'] });
    const lapsed = options({ now: Date.parse('2027-12-01T00:00:00Z') });
    expect(await share([imported('01J0000000000000000000000B'), grant], labForwardRoute(view, lapsed))).toEqual([]);
    const other = imported('01J0000000000000000000000C', 'test_other');
    expect(await share([other, grant], labForwardRoute(view, options()))).toEqual([]);
  });

  it('leaves the rest of the clinic’s share as the grant made it', async () => {
    const readings = makeEntries({ deviceId: patient.deviceId, count: 3, startedAt: Date.UTC(2026, 9, 20) });
    const { grant, view } = grantFor({ kinds: ['glucose', 'lab_result'] });
    const arrived = await share([...readings, grant], labForwardRoute(view, options()));
    expect(arrived.map((row) => row.id).sort()).toEqual(
      [...readings.filter((row) => view.project(row) !== null).map((row) => row.id)].sort(),
    );
  });
});

describe('the clinic’s check of a forwarded import', () => {
  const check = (row: SyncEntry, entries: unknown[], now = DURING) =>
    checkForwardedImport(row, entries, { patient: PATIENT, trusted: [DIRECTORY], shapes: ['test_analyte'], now });
  const row = imported('01J0000000000000000000000B');

  it('keeps it when the entry beside it verifies and names its bridge', () => {
    expect(check(row, [ENTRY])).toEqual({ ok: true, entry: ENTRY });
  });

  it('refuses it with no entry, an entry it cannot trust, or one that lapsed', () => {
    expect(check(row, [])).toEqual({ ok: false, refused: 'no_entry' });
    expect(check(row, ['junk', null, { entry: null }])).toEqual({ ok: false, refused: 'no_entry' });
    const forged = { ...ENTRY, entry: { ...ENTRY.entry, name: 'Another lab' } };
    expect(check(row, [forged])).toEqual({ ok: false, refused: 'entry' });
    expect(check(row, [ENTRY], Date.parse('2027-12-01T00:00:00Z'))).toEqual({ ok: false, refused: 'entry' });
  });

  it('refuses it for another patient, when a field changed, or of a shape not forwarded', () => {
    expect(checkForwardedImport(row, [ENTRY], { patient: 'c'.repeat(64), trusted: [DIRECTORY], shapes: ['test_analyte'], now: DURING })).toEqual({
      ok: false,
      refused: 'other_patient',
    });
    const payload = JSON.parse(row.payload) as { body: { body: { value: number } } };
    payload.body.body.value = 9.9;
    expect(check({ ...row, payload: JSON.stringify(payload) }, [ENTRY])).toEqual({ ok: false, refused: 'signature' });
    expect(check(imported('01J0000000000000000000000C', 'test_other'), [ENTRY])).toEqual({ ok: false, refused: 'shape' });
  });

  it('refuses it when the entry does not permit imports', () => {
    const receipts = signEntry({ ...base, bridgeKey: BRIDGE, kinds: ['bridge:receipt'] });
    expect(check(row, [receipts])).toEqual({ ok: false, refused: 'not_permitted' });
  });
});

describe('a forwarded copy, when the patient asks the clinic to remove their record', () => {
  it('goes with the patient’s own rows, whatever device ids the request names', async () => {
    const readings = makeEntries({ deviceId: patient.deviceId, count: 2, startedAt: Date.UTC(2026, 9, 20) });
    const forwarded = imported('01J0000000000000000000000B');
    const held = createMemoryStore([...readings, forwarded]);
    const request = createErasureRequest(patient, { peer: CLINIC, scope: { deviceIds: [patient.deviceId] } });
    const receipt = await honourErasure(held, request, clinic, { holder: 'install', software: 'clinic/test' });
    expect(held.rows.size).toBe(0);
    expect(readErasureReceipt(receipt, request)).toMatchObject({ rowsRemoved: 3, rowsRemaining: 0 });
  });

  // The 2026-11-03 review: a scope naming lab results missed every copy, whose kind is `bridge:import`.
  it('goes with a request scoped to lab results, by the kind its shape stands for', async () => {
    const readings = makeEntries({ deviceId: patient.deviceId, count: 2, startedAt: Date.UTC(2026, 9, 20) });
    const forwarded = imported('01J0000000000000000000000B');
    const held = createMemoryStore([...readings, forwarded]);
    const request = createErasureRequest(patient, { peer: CLINIC, scope: { deviceIds: [patient.deviceId], kinds: ['lab_result'] } });
    const receipt = await honourErasure(held, request, clinic, { holder: 'install', software: 'clinic/test' });
    expect([...held.rows.keys()].sort()).toEqual(readings.map((row) => row.id).sort());
    expect(readErasureReceipt(receipt, request)).toMatchObject({ rowsRemoved: 1, rowsRemaining: 0 });
  });

  it('stays under a scope that names other kinds, or when its shape stands for none', async () => {
    const forwarded = imported('01J0000000000000000000000B');
    const other = imported('01J0000000000000000000000C', 'test_other');
    const held = createMemoryStore([forwarded, other]);
    const glucose = createErasureRequest(patient, { peer: CLINIC, scope: { deviceIds: [patient.deviceId], kinds: ['glucose'] } });
    await honourErasure(held, glucose, clinic, { holder: 'install', software: 'clinic/test' });
    expect(held.rows.size).toBe(2);
    const labs = createErasureRequest(patient, { peer: CLINIC, scope: { deviceIds: [patient.deviceId], kinds: ['lab_result'] } });
    await honourErasure(held, labs, clinic, { holder: 'install', software: 'clinic/test' });
    expect([...held.rows.keys()]).toEqual([other.id]);
  });

  it('goes with a stop-and-remove scoped to lab results, as an erasure does', async () => {
    const forwarded = imported('01J0000000000000000000000B');
    const held = createMemoryStore([forwarded]);
    const revocation = createRevocation(
      patient,
      { mode: 'stop_and_remove', peer: CLINIC, scope: { deviceIds: [patient.deviceId], kinds: ['lab_result'] } },
      Date.parse('2026-11-02T00:00:00Z'),
    );
    expect(await applyRevocation(held, revocation, { holderDeviceId: clinic.deviceId })).toMatchObject({ removed: 1 });
    expect(held.rows.size).toBe(0);
  });
});
