import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bytesToHex } from '@cosys/crypto';
import { ulid } from '@cosys/crypto/ulid';
import { registerKinds } from '@cosys/record/kinds';
import { FULL_VIEW } from '@cosys/record/views';
import { createErasureRequest, erasureRoute, honourErasure, readErasureReceipt } from '../src/erasure.ts';
import { identityFromSeed } from '../src/identity.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import type { SyncEntry } from '../src/messages.ts';
import { admitAny, runSession } from '../src/session.ts';
import { createMemoryStore } from '../src/store.ts';

registerKinds('test_erasure_post_rows', { glucose: { travels: true } });

const patient = identityFromSeed('patient-dev-1', new Uint8Array(32).fill(21));
const clinic = identityFromSeed('clinic-dev-1', new Uint8Array(32).fill(22));
const clinicHex = bytesToHex(clinic.publicKey);

function reading(now: number, mgdl: number): SyncEntry {
  const at = new Date(now).toISOString();
  return {
    id: ulid(now),
    kind: 'glucose',
    occurredAt: at,
    recordedAt: at,
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify({ mgdl }),
    glucoseMgdl: mgdl,
    aiModelId: null,
    aiSuggestion: null,
  };
}

describe('honourErasure post-request row preservation', () => {
  it('preserves rows authored after the erasure request when an offline holder drains both together', async () => {
    const t1 = 1_700_000_001_000;
    const t2 = 1_700_000_002_000;
    const t3 = 1_700_000_003_000;
    const t4 = 1_700_000_004_000;

    const beforeRow = reading(t1, 145);
    const request = createErasureRequest(
      patient,
      { peer: clinicHex, scope: { deviceIds: [patient.deviceId] } },
      t2,
    );
    const afterRow = reading(t3, 108);

    // Patient holds pre-request row, erasure request, and post-request row under a live share.
    const patientStore = createMemoryStore([beforeRow, request, afterRow]);
    // Clinic already held beforeRow from an earlier sync before going offline.
    const clinicStore = createMemoryStore([beforeRow]);

    // Clinic reconnects and syncs through erasureRoute (which drops pre-request rows and sends
    // both the erasure request and post-request rows).
    const net = createLoopbackNetwork();
    const pt = net.join(patient.publicKey);
    const ct = net.join(clinic.publicKey);
    const acceptIter = ct.accept()[Symbol.asyncIterator]();
    const [pStream, cAccepted] = await Promise.all([
      pt.connect(clinic.publicKey),
      acceptIter.next(),
    ]);
    const cStream = cAccepted.value!;

    await Promise.all([
      runSession(pStream, {
        identity: patient,
        store: patientStore,
        view: erasureRoute(clinicHex, FULL_VIEW, [request]),
        authors: true,
        admit: admitAny,
        isInitiator: true,
      }),
      runSession(cStream, {
        identity: clinic,
        store: clinicStore,
        view: FULL_VIEW,
        authors: false,
        admit: admitAny,
        isInitiator: false,
      }),
    ]);

    assert.equal(clinicStore.rows.has(beforeRow.id), true);
    assert.equal(clinicStore.rows.has(request.id), true);
    assert.equal(clinicStore.rows.has(afterRow.id), true);

    // Clinic honours the erasure request: beforeRow must be removed, afterRow must survive.
    const receipt = await honourErasure(
      clinicStore,
      request,
      clinic,
      { holder: 'install', software: 'clinic/1.0' },
      t4,
    );
    const verified = readErasureReceipt(receipt, request);
    assert.notEqual(verified, null);
    assert.equal(verified!.rowsRemoved, 1);
    assert.equal(verified!.rowsRemaining, 0);
    assert.equal(clinicStore.rows.has(beforeRow.id), false);
    assert.equal(
      clinicStore.rows.has(afterRow.id),
      true,
      'post-request reading must not be destroyed by an earlier erasure request',
    );
  });
});
