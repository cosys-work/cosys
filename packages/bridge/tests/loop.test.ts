import { bytesToHex } from '@cosys/crypto';
import {
  addressOf,
  createMemoryMailbox,
  identityFromSeed,
  MESSAGE_TYPE,
  openFromMailbox,
  verifyBridgeRow,
  type DeviceIdentity,
  type Mailbox,
  type SyncEntry,
} from '@cosys/peer';
import { registerImportShapes } from '@cosys/record/bridge';
import { originOf } from '@cosys/record/protocols';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { keepForeign, type Codec } from '../src/codec.ts';
import { listInbox, type Received } from '../src/inbox.ts';
import { runOnce } from '../src/loop.ts';
import { createOutbox } from '../src/outbox.ts';
import { createMemoryState } from '../src/state.ts';

/**
 * The actor loop end to end (ADR-22 §1; PLAN M19-1): a foreign object in, a signed row in one
 * patient's mailbox out, which the patient's phone opens and keeps. The codec here is the
 * smallest one there could be, over a shape this test registers: the loop does not know what it
 * carries.
 */

registerImportShapes('test-bridge', {
  test_reading: z.strictObject({ value: z.number(), unit: z.string() }),
});

interface Reading {
  readonly id: string;
  readonly subject: string;
  readonly values: readonly {
    readonly id: string;
    readonly value: number;
    readonly unit: string;
  }[];
  readonly takenAt: string;
}

const codec: Codec<Reading> = {
  decode(item) {
    const reading = item.object;
    if (reading.values.length === 0) return { outcome: 'refuse', reason: 'no values' };
    if (reading.subject === 'explodes') throw new Error('unreadable');
    return {
      outcome: 'write',
      subject: reading.subject,
      rows: reading.values.map((value) => ({
        kind: 'bridge:import' as const,
        occurredAt: reading.takenAt,
        body: {
          refs: [
            {
              role: 'origin',
              to: originOf('fhir', `Observation/${value.id}`)!,
              kind: 'origin' as const,
            },
          ],
          as: 'test_reading',
          body: { value: value.value, unit: value.unit },
          foreign: keepForeign(item.raw),
        },
      })),
    };
  },
};

const received = (key: string, reading: Reading): Received<Reading> => ({
  key,
  object: reading,
  raw: { mediaType: 'application/json', text: JSON.stringify(reading) },
  receivedAt: '2026-10-22T10:00:00+05:45',
});
const reading = (id: string, subject: string, values: Reading['values']): Reading => ({
  id,
  subject,
  values,
  takenAt: '2026-10-21T08:00:00+05:45',
});

function world() {
  const bridge = identityFromSeed('bridge-1', new Uint8Array(32).fill(5));
  const patient = identityFromSeed('patient-phone', new Uint8Array(32).fill(6));
  const patientKey = bytesToHex(patient.publicKey);
  const mailbox = createMemoryMailbox();
  const outbox = createOutbox({
    identity: bridge,
    instance: 'estate-1',
    addressOf: async () => addressOf(patient),
    depositTo: () => mailbox,
    now: () => new Date('2026-10-22T04:15:00Z'),
  });
  const state = createMemoryState();
  const paired = new Map([[bytesToHex(bridge.publicKey), new Set(['bridge:import'])]]);
  return { bridge, patient, patientKey, mailbox, outbox, state, paired };
}

/** What the patient's phone opens from its mailbox, and keeps after checking each row. */
async function phoneOpens(
  patient: DeviceIdentity,
  mailbox: Mailbox,
  paired: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<readonly SyncEntry[]> {
  const kept: SyncEntry[] = [];
  for (const item of await mailbox.collect()) {
    const delivery = await openFromMailbox(
      patient,
      (async function* () {
        yield item.blob;
      })(),
    );
    for await (const message of delivery.messages) {
      if (message.type !== MESSAGE_TYPE.batch) continue;
      for (const row of message.body.rows as SyncEntry[]) {
        if ('payload' in verifyBridgeRow(row, paired, bytesToHex(patient.publicKey)))
          kept.push(row);
      }
    }
  }
  return kept;
}

describe('the bridge loop', () => {
  it('turns a foreign object into signed rows the patient’s phone keeps, one per origin', async () => {
    const { patient, patientKey, mailbox, outbox, state, paired } = world();
    await state.pair('lab-patient-17', patientKey);
    const inbox = listInbox([
      received(
        'r1',
        reading('r1', 'lab-patient-17', [
          { id: 'hba1c-1', value: 6.1, unit: '%' },
          { id: 'fbs-1', value: 104, unit: 'mg/dL' },
        ]),
      ),
    ]);
    const report = await runOnce({ inbox, codec, outbox, state });
    expect(report).toEqual({ written: 1, rows: 2, duplicate: 0, deferred: 0, refused: 0 });
    expect(inbox.settled).toEqual([{ key: 'r1', outcome: 'written' }]);
    const kept = await phoneOpens(patient, mailbox, paired);
    expect(kept.map((row) => row.kind)).toEqual(['bridge:import', 'bridge:import']);
    expect(kept.every((row) => row.deviceId === 'bridge-1')).toBe(true);
  });

  it('writes nothing for an object it has already written, however it arrives again', async () => {
    const { patientKey, mailbox, outbox, state } = world();
    await state.pair('lab-patient-17', patientKey);
    const object = reading('r1', 'lab-patient-17', [{ id: 'hba1c-1', value: 6.1, unit: '%' }]);
    await runOnce({ inbox: listInbox([received('first-export', object)]), codec, outbox, state });
    await mailbox.purgeCollected((await mailbox.collect()).map((item) => item.receipt));
    const again = listInbox([received('second-export', object)]);
    expect(await runOnce({ inbox: again, codec, outbox, state })).toMatchObject({
      duplicate: 1,
      rows: 0,
    });
    expect(mailbox.held()).toBe(0);
  });

  it('writes only what is new when a report repeats results it already carried', async () => {
    const { patient, patientKey, mailbox, outbox, state, paired } = world();
    await state.pair('lab-patient-17', patientKey);
    await runOnce({
      inbox: listInbox([
        received('r1', reading('r1', 'lab-patient-17', [{ id: 'hba1c-1', value: 6.1, unit: '%' }])),
      ]),
      codec,
      outbox,
      state,
    });
    await mailbox.purgeCollected((await mailbox.collect()).map((item) => item.receipt));
    const fuller = reading('r1', 'lab-patient-17', [
      { id: 'hba1c-1', value: 6.1, unit: '%' },
      { id: 'ldl-1', value: 92, unit: 'mg/dL' },
    ]);
    expect(
      await runOnce({ inbox: listInbox([received('r1-final', fuller)]), codec, outbox, state }),
    ).toMatchObject({ rows: 1 });
    const kept = await phoneOpens(patient, mailbox, paired);
    expect(kept).toHaveLength(1);
    expect(JSON.parse(kept[0]!.payload).body.body).toEqual({ value: 92, unit: 'mg/dL' });
  });

  it('holds a result for a subject nobody paired yet, and sends it once they do', async () => {
    const { patient, patientKey, mailbox, outbox, state, paired } = world();
    const inbox = listInbox([
      received('r2', reading('r2', 'lab-patient-18', [{ id: 'tsh-1', value: 2.1, unit: 'mIU/L' }])),
    ]);
    // The items were received on 2026-10-22, so the loop reads that day's clock: on the real one
    // they pass the deferral limit and are refused (failed every run from 2026-11-21).
    const now = () => Date.parse('2026-10-22T04:15:00Z');
    expect(await runOnce({ inbox, codec, outbox, state, now })).toMatchObject({
      deferred: 1,
      rows: 0,
    });
    expect(mailbox.held()).toBe(0);
    await state.pair('lab-patient-18', patientKey);
    expect(await runOnce({ inbox, codec, outbox, state, now })).toMatchObject({
      written: 1,
      rows: 1,
      deferred: 0,
    });
    expect(await phoneOpens(patient, mailbox, paired)).toHaveLength(1);
    expect(await state.deferred()).toEqual([]);
  });

  it('refuses what the codec refuses or cannot read, and tells the inbox why', async () => {
    const { outbox, state } = world();
    const inbox = listInbox([
      received('empty', reading('empty', 'lab-patient-17', [])),
      received('bad', reading('bad', 'explodes', [{ id: 'x', value: 1, unit: '' }])),
    ]);
    expect(await runOnce({ inbox, codec, outbox, state })).toMatchObject({ refused: 2 });
    expect(inbox.settled).toEqual([
      { key: 'empty', outcome: 'refused', reason: 'no values' },
      { key: 'bad', outcome: 'refused', reason: 'the codec could not read it' },
    ]);
  });

  it('is refused on the phone when the bridge is not one the patient paired with', async () => {
    const { patient, patientKey, mailbox, outbox, state } = world();
    await state.pair('lab-patient-17', patientKey);
    await runOnce({
      inbox: listInbox([
        received('r1', reading('r1', 'lab-patient-17', [{ id: 'hba1c-1', value: 6.1, unit: '%' }])),
      ]),
      codec,
      outbox,
      state,
    });
    expect(await phoneOpens(patient, mailbox, new Map())).toEqual([]);
  });
});
