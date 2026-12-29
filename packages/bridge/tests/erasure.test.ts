import { bytesToHex } from '@cosys/crypto';
import {
  addressOf,
  createErasureRequest,
  createMemoryMailbox,
  identityFromSeed,
  MESSAGE_TYPE,
  openFromMailbox,
  readBridgeReceipt,
  type SyncEntry,
} from '@cosys/peer';
import { registerImportShapes } from '@cosys/record/bridge';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { Codec } from '../src/codec.ts';
import { answerErasures } from '../src/erasure.ts';
import { listInbox, type Received } from '../src/inbox.ts';
import { runOnce } from '../src/loop.ts';
import { createOutbox } from '../src/outbox.ts';
import { createMemoryState } from '../src/state.ts';

/** Erasure through a bridge, and how long a bridge holds what nobody claimed (PLAN M19-5). */

registerImportShapes('test-bridge-erasure', {
  test_reading: z.strictObject({ value: z.number() }),
});

interface Reading {
  readonly id: string;
  readonly subject: string;
  readonly final: boolean;
}
const codec: Codec<Reading> = {
  decode: ({ object }) =>
    object.final
      ? {
          outcome: 'write',
          subject: object.subject,
          rows: [
            {
              kind: 'bridge:import',
              occurredAt: '2026-10-21T08:00:00+05:45',
              body: {
                refs: [{ role: 'origin', to: `csv:lab/${object.id}`, kind: 'origin' }],
                as: 'test_reading',
                body: { value: 1 },
                foreign: { mediaType: 'text/csv', text: object.id },
              },
            },
          ],
        }
      : { outcome: 'defer', reason: 'preliminary', subject: object.subject },
};
const item = (
  id: string,
  subject: string,
  final = true,
  receivedAt = '2026-10-22T10:00:00+05:45',
): Received<Reading> => ({
  key: id,
  object: { id, subject, final },
  raw: { mediaType: 'text/csv', text: id },
  receivedAt,
});

function world() {
  const bridge = identityFromSeed('bridge-1', new Uint8Array(32).fill(5));
  const patient = identityFromSeed('patient-phone', new Uint8Array(32).fill(6));
  const PATIENT = bytesToHex(patient.publicKey);
  const mailbox = createMemoryMailbox();
  const state = createMemoryState();
  const outbox = createOutbox({
    identity: bridge,
    instance: 'estate-1',
    addressOf: async () => addressOf(patient),
    depositTo: () => mailbox,
  });
  return { bridge, BRIDGE: bytesToHex(bridge.publicKey), patient, PATIENT, mailbox, state, outbox };
}

async function opened(
  patient: ReturnType<typeof world>['patient'],
  mailbox: ReturnType<typeof world>['mailbox'],
) {
  const rows: SyncEntry[] = [];
  for (const held of await mailbox.collect()) {
    const delivery = await openFromMailbox(
      patient,
      (async function* () {
        yield held.blob;
      })(),
    );
    for await (const message of delivery.messages) {
      if (message.type === MESSAGE_TYPE.batch) rows.push(...(message.body.rows as SyncEntry[]));
    }
  }
  await mailbox.purgeCollected((await mailbox.collect()).map((held) => held.receipt));
  return rows;
}

describe('erasure through a bridge', () => {
  it('forgets everything it holds for the patient and answers with a receipt the phone accepts', async () => {
    const { bridge, BRIDGE, patient, PATIENT, mailbox, state, outbox } = world();
    await state.pair('csv:lab/patient/1', PATIENT);
    await runOnce({
      inbox: listInbox([item('r1', 'csv:lab/patient/1'), item('r2', 'csv:lab/patient/1', false)]),
      codec,
      outbox,
      state,
    });
    const written = await opened(patient, mailbox);
    expect(written).toHaveLength(1);

    const request = createErasureRequest(patient, {
      peer: BRIDGE,
      scope: { deviceIds: ['bridge-1'] },
    });
    const report = await answerErasures({
      rows: [request],
      identity: bridge,
      state,
      outbox,
      foreignKeeps: 'The lab keeps its own record of your tests. This bridge cannot reach it.',
      backupWindowDays: 30,
    });
    expect(report).toEqual({ answered: 1, ignored: 0 });
    expect(await state.patientOf('csv:lab/patient/1')).toBeUndefined();
    expect(await state.rowsFor('csv:lab/r1')).toBeUndefined();
    expect(await state.deferred()).toEqual([]);

    const [receipt] = await opened(patient, mailbox);
    const read = readBridgeReceipt(receipt!, request);
    expect(read?.body).toMatchObject({ purged: [written[0]!.id], backups: { retentionDays: 30 } });
    expect(read?.body.foreignKeeps).toMatch(/cannot reach it/);
  });

  it('answers a request once, and ignores one addressed to another holder', async () => {
    const { bridge, BRIDGE, patient, state, outbox, mailbox } = world();
    const request = createErasureRequest(patient, {
      peer: BRIDGE,
      scope: { deviceIds: ['bridge-1'] },
    });
    const elsewhere = createErasureRequest(patient, {
      peer: 'c'.repeat(64),
      scope: { deviceIds: ['bridge-1'] },
    });
    const options = {
      identity: bridge,
      state,
      outbox,
      foreignKeeps: 'Nothing.',
      backupWindowDays: 0,
    };
    expect(await answerErasures({ ...options, rows: [request, elsewhere] })).toEqual({
      answered: 1,
      ignored: 1,
    });
    expect(await answerErasures({ ...options, rows: [request] })).toEqual({
      answered: 0,
      ignored: 0,
    });
    expect(mailbox.held()).toBe(1);
  });

  it('is not read as an answer to a different request', async () => {
    const { bridge, BRIDGE, patient, mailbox, state, outbox } = world();
    const first = createErasureRequest(
      patient,
      { peer: BRIDGE, scope: { deviceIds: ['bridge-1'] } },
      Date.parse('2026-10-22T10:00:00Z'),
    );
    const second = createErasureRequest(
      patient,
      { peer: BRIDGE, scope: { deviceIds: ['bridge-1'] } },
      Date.parse('2026-10-22T11:00:00Z'),
    );
    await answerErasures({
      rows: [first],
      identity: bridge,
      state,
      outbox,
      foreignKeeps: 'Nothing.',
      backupWindowDays: 0,
    });
    const [receipt] = await opened(patient, mailbox);
    expect(readBridgeReceipt(receipt!, first)).not.toBeNull();
    expect(readBridgeReceipt(receipt!, second)).toBeNull();
  });
});

describe('what nobody claims', () => {
  it('is held for thirty days and then dropped', async () => {
    const { state, outbox } = world();
    const old = item('r9', 'csv:lab/patient/9', true, '2026-09-01T10:00:00+05:45');
    const inbox = listInbox([old]);
    const now = () => Date.parse('2026-09-15T10:00:00+05:45');
    expect(await runOnce({ inbox, codec, outbox, state, now })).toMatchObject({ deferred: 1 });
    const later = () => Date.parse('2026-10-15T10:00:00+05:45');
    const report = await runOnce({ inbox: listInbox([]), codec, outbox, state, now: later });
    expect(report).toMatchObject({ deferred: 0, refused: 1 });
    expect(await state.deferred()).toEqual([]);
  });
});
