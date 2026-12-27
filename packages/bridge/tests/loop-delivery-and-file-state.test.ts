import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { bytesToHex } from '@cosys/crypto';
import { FOREIGN_TEXT_MAX, registerImportShapes } from '@cosys/record/bridge';
import {
  addressOf,
  createMemoryMailbox,
  identityFromSeed,
  MESSAGE_TYPE,
  openFromMailbox,
  type SyncEntry,
} from '@cosys/peer';
import type { Codec } from '../src/codec.ts';
import { listInbox, type Received } from '../src/inbox.ts';
import { runOnce } from '../src/loop.ts';
import { createOutbox, type Outbox } from '../src/outbox.ts';
import { openFileState } from '../src/service/file-state.ts';
import { createMemoryState } from '../src/state.ts';

registerImportShapes('test_bridge_loop_delivery', {
  lab_result: z.object({ value: z.number() }),
});

const bridgeId = identityFromSeed('bridge-loop-1', new Uint8Array(32).fill(61));
const patientA = identityFromSeed('patient-loop-a', new Uint8Array(32).fill(62));
const patientB = identityFromSeed('patient-loop-b', new Uint8Array(32).fill(63));
const patientAKey = bytesToHex(patientA.publicKey);
const patientBKey = bytesToHex(patientB.publicKey);

describe('bridge loop delivery durability, outbox byte batching, and file-state recovery', () => {
  it('defers failed deliveries in runOnce without losing the failed item or remaining inbox items', async () => {
    const state = createMemoryState();
    await state.pair('fhir:Patient/A', patientAKey);
    await state.pair('fhir:Patient/B', patientBKey);

    const now = 1_700_000_000_000;
    const at = new Date(now).toISOString();
    const items: Received<{ subject: string; id: string }>[] = [
      {
        key: 'item-a',
        object: { subject: 'fhir:Patient/A', id: 'obs-a' },
        raw: { mediaType: 'application/json', text: '{"a":1}' },
        receivedAt: at,
      },
      {
        key: 'item-b',
        object: { subject: 'fhir:Patient/B', id: 'obs-b' },
        raw: { mediaType: 'application/json', text: '{"b":2}' },
        receivedAt: at,
      },
    ];
    const inbox = listInbox(items);
    const codec: Codec<{ subject: string; id: string }> = {
      decode(item) {
        return {
          outcome: 'write',
          subject: item.object.subject,
          rows: [
            {
              kind: 'bridge:import',
              occurredAt: item.receivedAt,
              body: {
                refs: [
                  { role: 'origin', to: `fhir:Observation/${item.object.id}`, kind: 'origin' },
                ],
                as: 'lab_result',
                body: { value: 1 },
                foreign: { mediaType: 'application/json', text: item.raw.text },
              },
            },
          ],
        };
      },
    };

    const deliveredTo: string[] = [];
    let failA = true;
    const outbox: Outbox = {
      async deliverRows(_patient, rows) {
        return rows;
      },
      async deliver(patient, drafts) {
        if (patient === patientAKey && failA) throw new Error('patient A mailbox unavailable');
        deliveredTo.push(patient);
        return drafts.map(
          (d, i) =>
            ({
              id: `01HF7YAT00000000000000000${deliveredTo.length}${i}`,
              kind: d.kind,
              occurredAt: d.occurredAt,
              recordedAt: at,
              deviceId: bridgeId.deviceId,
              source: 'system',
              supersedesId: null,
              targetId: null,
              payload: '{}',
              glucoseMgdl: null,
              aiModelId: null,
              aiSuggestion: null,
            }) as SyncEntry,
        );
      },
    };

    // Run 1: delivery to patient A fails; item-a must be deferred and item-b must still deliver.
    const r1 = await runOnce({ inbox, codec, outbox, state, now: () => now });
    assert.equal(r1.deferred, 1);
    assert.equal(r1.written, 1);
    assert.deepEqual(deliveredTo, [patientBKey]);
    assert.deepEqual(
      (await state.deferred()).map((i) => i.key),
      ['item-a'],
    );

    // Run 2: patient A recovers; deferred item-a delivers on retry.
    failA = false;
    const r2 = await runOnce({ inbox, codec, outbox, state, now: () => now + 1000 });
    assert.equal(r2.written, 1);
    assert.equal(r2.deferred, 0);
    assert.deepEqual(deliveredTo, [patientBKey, patientAKey]);
    assert.equal((await state.deferred()).length, 0);
  });

  it('recovers openFileState write queue after a transient disk write error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cosys-file-state-'));
    try {
      const filePath = join(dir, 'state.json');
      const state = await openFileState(filePath);
      await state.pair('fhir:Patient/1', patientAKey);

      // Make directory read-only to inject a transient write/rename failure.
      chmodSync(dir, 0o555);
      await assert.rejects(() => state.pair('fhir:Patient/2', patientAKey));

      // Restore directory permissions; subsequent writes must succeed and persist to disk.
      chmodSync(dir, 0o755);
      await state.pair('fhir:Patient/3', patientBKey);

      const persisted = JSON.parse(readFileSync(filePath, 'utf8')) as {
        subjects: Record<string, string>;
      };
      assert.equal(persisted.subjects['fhir:Patient/3'], patientBKey);
    } finally {
      chmodSync(dir, 0o755);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('splits outbox batches by wire byte budget so multi-row bridge:import deliveries fit under MAX_MESSAGE_BYTES', async () => {
    const box = createMemoryMailbox();
    const outbox = createOutbox({
      identity: bridgeId,
      instance: 'inst-1',
      addressOf: async () => addressOf(patientA),
      depositTo: () => box,
      now: () => new Date(1_700_000_000_000),
    });

    const at = new Date(1_700_000_000_000).toISOString();
    const text = 'x'.repeat(FOREIGN_TEXT_MAX - 1000); // ~15 KiB, well within FOREIGN_TEXT_MAX
    const drafts = Array.from({ length: 5 }, (_, i) => ({
      kind: 'bridge:import' as const,
      occurredAt: at,
      body: {
        refs: [{ role: 'origin', to: `fhir:Observation/large-${i}`, kind: 'origin' as const }],
        as: 'lab_result',
        body: { value: i },
        foreign: { mediaType: 'text/plain', text },
      },
    }));

    const sent = await outbox.deliver(patientAKey, drafts);
    assert.equal(sent.length, 5);
    assert.equal(box.held(), 1);

    const [frame] = await box.collect();
    const delivery = await openFromMailbox(
      patientA,
      (async function* () {
        yield frame!.blob;
      })(),
    );
    let receivedRows = 0;
    for await (const msg of delivery.messages) {
      if (msg.type === MESSAGE_TYPE.batch) receivedRows += msg.body.rows.length;
    }
    assert.equal(receivedRows, 5);
  });
});
