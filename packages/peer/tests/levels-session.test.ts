import { describe, expect, it } from 'vitest';

import { ulid } from '../src/deps.ts';
import { grantView, type GrantPayload } from '../src/grants.ts';
import { identityFromSeed } from '../src/identity.ts';
import { createLoopbackNetwork } from '../src/loopback.ts';
import type { SyncEntry } from '../src/messages.ts';
import type { AlertLines, TargetBand } from './health-views.ts';
import { admitAny, runSession } from '../src/session.ts';
import { createMemoryStore } from '../src/store.ts';
import type { PeerStream } from '../src/transport.ts';

/**
 * The three levels over a **live session** (PLAN M11 acceptance, ADR-18 §2 and §3; ADR-15 §9
 * step 3, the direct path).
 *
 * `levels.test.ts` walks what a projection emits and `src/data/peer/levels-wire.test.ts` opens
 * every mailbox frame with the caregiver's key. This is the third way a row reaches a caregiver:
 * a direct session, where the view is applied inside `runSession` rather than by the mailbox
 * deposit. What is walked is every row the caregiver's store was handed to apply, which is
 * everything that opened cleanly off the stream.
 */

const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));

const band: TargetBand = { lowMgdl: 80, highMgdl: 130, source: 'plan' };
const lines: AlertLines = {
  underUrgentMgdl: 54,
  underLowMgdl: 70,
  referralMgdl: 325,
  sources: { under_urgent: 'ada_2026', under_low: 'who_pen', at_or_over_referral: 'who_pen' },
};

let clock = Date.UTC(2026, 8, 20, 6, 0, 0);
function row(kind: string, payload: object, glucoseMgdl: number | null = null): SyncEntry {
  clock += 60 * 60 * 1000;
  const at = new Date(clock).toISOString();
  return {
    id: ulid(clock),
    kind: kind as SyncEntry['kind'],
    occurredAt: at,
    recordedAt: at,
    deviceId: patient.deviceId,
    source: 'manual',
    supersedesId: null,
    targetId: null,
    payload: JSON.stringify(payload),
    glucoseMgdl,
    aiModelId: null,
    aiSuggestion: null,
  };
}

const reading = (mgdl: number) =>
  row('glucose', { valueMgdl: mgdl, context: 'fasting', enteredUnit: 'mg/dL' }, mgdl);

const record = (): SyncEntry[] => [
  reading(48),
  reading(62),
  reading(110),
  reading(160),
  reading(340),
  row('insulin', { name: 'Lantus', units: 8.5, site: 'abdomen' }),
  row('medication', { name: 'Metformin', doseText: '500 mg', status: 'taken' }),
  row('meal', { description: 'dal bhat, 2 cups', selfTag: 'amber' }),
  row('blood_pressure', { systolicMmhg: 128, diastolicMmhg: 82, pulseBpm: 74 }),
  row('weight', { weightKg: 72.4, enteredUnit: 'kg' }),
  row('lab_result', { analyte: 'hba1c', value: 7.4, unit: '%', reportDate: '2026-09-01' }),
  row('note', { text: 'walked 5 km' }),
];

function numbersIn(value: unknown, path = '$'): string[] {
  if (typeof value === 'number') return [path];
  if (typeof value === 'string' && /^[[{]/.test(value)) {
    try {
      return numbersIn(JSON.parse(value) as unknown, `${path}<json>`);
    } catch {
      return [];
    }
  }
  if (Array.isArray(value))
    return value.flatMap((item, index) => numbersIn(item, `${path}[${index}]`));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, child]) => numbersIn(child, `${path}.${key}`));
  }
  return [];
}

async function deliverOver(grant: GrantPayload): Promise<SyncEntry[]> {
  const network = createLoopbackNetwork();
  const left = network.join(patient.publicKey);
  const right = network.join(daughter.publicKey);
  const incoming = right.accept()[Symbol.asyncIterator]();
  const dialled = await left.connect(daughter.publicKey);
  const answered = (await incoming.next()).value as PeerStream;

  const received: SyncEntry[] = [];
  const inner = createMemoryStore();
  const caregiverStore = {
    ...inner,
    async applyRows(rows: readonly SyncEntry[]) {
      received.push(...rows);
      return inner.applyRows(rows);
    },
  };

  const [sent] = await Promise.all([
    runSession(dialled, {
      identity: patient,
      store: createMemoryStore(record()),
      view: grantView(grant, { band, lines }),
      isInitiator: true,
      authors: true,
      admit: admitAny,
    }),
    runSession(answered, {
      identity: daughter,
      store: caregiverStore,
      view: grantView({ peer: 'b'.repeat(64), view: 'full', attachments: false }),
      isInitiator: false,
      // The caregiver's install holds a record it does not author, so it sends nothing back.
      authors: false,
      admit: admitAny,
    }),
  ]);
  expect(sent.status).toBe('complete');
  return received;
}

const peer = 'a'.repeat(64);

describe.each([
  ['Band', { peer, view: 'glucose_band', alsoViews: ['medication_taken'], attachments: false }],
  ['Alerts only', { peer, view: 'glucose_alert', attachments: false, emergency: true }],
] as const)('%s over a direct session', (_, grant) => {
  it('delivers rows, and no number in any field of any of them', async () => {
    const received = await deliverOver(grant as GrantPayload);
    expect(received.length).toBeGreaterThan(0);
    for (const entry of received) expect(numbersIn(entry), JSON.stringify(entry)).toEqual([]);
  });
});

describe('the control', () => {
  it('an Exact grant delivers the numbers, so the walk is able to see one', async () => {
    const received = await deliverOver({ peer, view: 'full', attachments: false });
    expect(received.flatMap((entry) => numbersIn(entry)).length).toBeGreaterThan(0);
  });
});
