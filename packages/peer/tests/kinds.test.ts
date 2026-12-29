import { describe, expect, it } from 'vitest';

import { bytesToHex, registerKinds, ulid } from '../src/deps.ts';
import { createGrant, grantView } from '../src/grants.ts';
import { identityFromSeed } from '../src/identity.ts';
import { syncEntrySchema, type SyncEntry } from '../src/messages.ts';

/**
 * This package asks the kind registry, and knows no kind of its own (the handoff's WP2).
 *
 * A modality this package has never heard of registers two kinds, one that travels and one that
 * does not, and the wire and the grant treat them as the registration says, with no change here.
 * That is what lets the posts modality (WP3) exist without touching `@cosys/peer`.
 */

registerKinds('test-peer-modality', {
  'test_peer:shared': { travels: true },
  'test_peer:private': { travels: false },
});

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));

function row(kind: string): SyncEntry {
  const at = '2026-10-21T10:00:00+05:45';
  return {
    id: ulid(),
    kind,
    occurredAt: at,
    recordedAt: at,
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: '{}',
    glucoseMgdl: null,
    aiModelId: null,
    aiSuggestion: null,
  };
}

describe('a kind a modality registered', () => {
  it('is a row the wire accepts, and one nobody registered is not', () => {
    expect(syncEntrySchema.safeParse(row('test_peer:shared')).success).toBe(true);
    expect(syncEntrySchema.safeParse(row('test_peer:private')).success).toBe(true);
    expect(syncEntrySchema.safeParse(row('test_peer:unregistered')).success).toBe(false);
  });

  it('travels under a full grant only when its modality said it does', () => {
    const grant = createGrant(patient, {
      peer: bytesToHex(daughter.publicKey),
      view: 'full',
      attachments: false,
    });
    const view = grantView(JSON.parse(grant.payload));
    const shared = row('test_peer:shared');
    expect(view.project(shared)).toEqual(shared);
    expect(view.project(row('test_peer:private'))).toBeNull();
    expect(view.project(row('test_peer:unregistered'))).toBeNull();
  });
});
