import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { bytesToHex } from '@cosys/crypto';
import { concatBytes } from '@cosys/crypto/bytes';
import { ulid } from '@cosys/crypto/ulid';
import { registerImportShapes } from '@cosys/record/bridge';
import {
  addressOf,
  bridgePairingAssertion,
  createErasureRequest,
  createMemoryMailbox,
  identityFromSeed,
  MESSAGE_TYPE,
  openFromMailbox,
  readBridgeReceipt,
  sealForMailbox,
  signAssertion,
  type Mailbox,
  type Message,
  type SyncEntry,
} from '@cosys/peer';
import type { Codec } from '../src/codec.ts';
import { offerPairing } from '../src/pairing.ts';
import type { BridgeNetwork } from '../src/service/network.ts';
import { tick } from '../src/service/tick.ts';
import { createMemoryState } from '../src/state.ts';

registerImportShapes('test_bridge_erasure_durability', {
  lab_result: z.object({ value: z.number() }),
});

const bridgeId = identityFromSeed('bridge-dev-1', new Uint8Array(32).fill(41));
const patientId = identityFromSeed('patient-dev-1', new Uint8Array(32).fill(42));
const bridgeKey = bytesToHex(bridgeId.publicKey);
const patientKey = bytesToHex(patientId.publicKey);
const SUBJECT = 'fhir:Patient/42';

async function sealRowsToBridge(
  rows: readonly SyncEntry[],
  sessionId: string,
): Promise<Uint8Array> {
  const msgs: Message[] = [
    {
      type: MESSAGE_TYPE.batch,
      body: { deviceId: patientId.deviceId, after: null, rows: [...rows] },
    },
    { type: MESSAGE_TYPE.done },
  ];
  const parts: Uint8Array[] = [];
  for await (const p of sealForMailbox(
    patientId,
    addressOf(bridgeId),
    (async function* () {
      yield* msgs;
    })(),
    sessionId,
  )) {
    parts.push(p);
  }
  return concatBytes(parts);
}

async function openReceiptsFromOutbox(box: Mailbox): Promise<SyncEntry[]> {
  const items = await box.collect();
  const rows: SyncEntry[] = [];
  for (const item of items) {
    const delivery = await openFromMailbox(
      patientId,
      (async function* () {
        yield item.blob;
      })(),
    );
    for await (const msg of delivery.messages) {
      if (msg.type === MESSAGE_TYPE.batch) {
        rows.push(...(msg.body.rows as SyncEntry[]));
      }
    }
  }
  return rows;
}

describe('bridge tick erasure durability and unpair+erase ordering', () => {
  it('does not purge the erasure_request frame on transient outbox failure and preserves purged rowIds on retry', async () => {
    let clock = 1_700_000_000_000;
    const state = createMemoryState();
    const intakeBox = createMemoryMailbox();
    const patientInboundBox = createMemoryMailbox();
    const patientOutboxBox = createMemoryMailbox();
    let failDeposit = false;

    const network: BridgeNetwork = {
      async publish() {},
      async addressOf() {
        return addressOf(patientId);
      },
      depositTo(): Mailbox {
        return {
          async deposit(blob) {
            if (failDeposit) throw new Error('transient mailbox outage');
            await patientOutboxBox.deposit(blob);
          },
          collect: (o) => patientOutboxBox.collect(o),
          purgeCollected: (r) => patientOutboxBox.purgeCollected(r),
          waitForMail: (o) => patientOutboxBox.waitForMail(o),
        };
      },
      inbound(patients) {
        return patients.includes(patientKey) ? [intakeBox, patientInboundBox] : [intakeBox];
      },
    };

    const codec: Codec<{ seq: number }> = {
      decode(item) {
        return {
          outcome: 'write',
          subject: SUBJECT,
          rows: [
            {
              kind: 'bridge:import',
              occurredAt: item.receivedAt,
              body: {
                refs: [
                  { role: 'origin', to: `fhir:Observation/obs-${item.object.seq}`, kind: 'origin' },
                ],
                as: 'lab_result',
                body: { value: item.object.seq },
                foreign: { mediaType: 'application/json', text: item.raw.text },
              },
            },
          ],
        };
      },
    };

    // 1. Pair patient and write one result so bridge holds written rowIds for patient.
    await state.pair(SUBJECT, patientKey);
    const writtenRowId = ulid(clock);
    await state.remember('fhir:Observation/obs-1', [writtenRowId], patientKey);

    // 2. Patient sends erasure_request into their inbound mailbox.
    clock += 1000;
    const erasureReq = createErasureRequest(
      patientId,
      { peer: bridgeKey, scope: { deviceIds: [patientId.deviceId] } },
      clock,
    );
    await patientInboundBox.deposit(await sealRowsToBridge([erasureReq], 'erase-1'));

    // 3. First tick hits transient outbox failure while delivering receipt.
    failDeposit = true;
    await assert.rejects(
      () =>
        tick({
          identity: bridgeId,
          instance: 'inst-1',
          network,
          state,
          inbox: {
            async take() {
              return [];
            },
          },
          codec,
          foreignKeeps: 'Lab keeps original records.',
          backupWindowDays: 30,
          now: () => clock,
        }),
      /transient mailbox outage/,
    );

    // Frame must NOT have been purged yet so the next tick can retry.
    assert.equal(
      patientInboundBox.held(),
      1,
      'erasure_request frame must remain in mailbox after failed tick',
    );

    // 4. Outbox recovers; next tick must complete erasure and deliver a receipt listing writtenRowId.
    failDeposit = false;
    clock += 1000;
    const report = await tick({
      identity: bridgeId,
      instance: 'inst-1',
      network,
      state,
      inbox: {
        async take() {
          return [];
        },
      },
      codec,
      foreignKeeps: 'Lab keeps original records.',
      backupWindowDays: 30,
      now: () => clock,
    });

    assert.equal(report.erasures.answered, 1);
    assert.equal(patientInboundBox.held(), 0);
    assert.equal(await state.patientOf(SUBJECT), undefined);
    assert.equal(await state.rowsFor('fhir:Observation/obs-1'), undefined);

    const outboxRows = await openReceiptsFromOutbox(patientOutboxBox);
    const receiptRow = outboxRows.find((r) => r.kind === 'bridge:receipt');
    assert.ok(receiptRow, 'patient must receive a signed bridge:receipt');
    const parsedReceipt = readBridgeReceipt(receiptRow!, erasureReq);
    assert.notEqual(parsedReceipt, null);
    assert.deepEqual(parsedReceipt!.body.purged, [writtenRowId]);
  });

  it('drops deferred items when a patient sends a pairing revocation and an erasure_request in the same tick', async () => {
    let clock = 1_700_000_000_000;
    const state = createMemoryState();
    const intakeBox = createMemoryMailbox();
    const patientInboundBox = createMemoryMailbox();
    const patientOutboxBox = createMemoryMailbox();

    const network: BridgeNetwork = {
      async publish() {},
      async addressOf() {
        return addressOf(patientId);
      },
      depositTo: () => patientOutboxBox,
      inbound(patients) {
        return patients.includes(patientKey) ? [intakeBox, patientInboundBox] : [intakeBox];
      },
    };

    const deferringCodec: Codec<{ seq: number }> = {
      decode() {
        return { outcome: 'defer', reason: 'waiting for companion observations', subject: SUBJECT };
      },
    };

    // 1. Pair via assertion
    const code = await offerPairing({
      bridgeKey,
      subject: SUBJECT,
      state,
      expiresAt: clock + 86_400_000,
    });
    const pairingId = ulid(clock);
    const at = new Date(clock).toISOString();
    const pairingRow = signAssertion(
      { id: pairingId, deviceId: patientId.deviceId, occurredAt: at, recordedAt: at },
      bridgePairingAssertion({ bridgeKey, subject: SUBJECT, code, validFrom: at }),
      patientId.secretKey,
    );
    await intakeBox.deposit(await sealRowsToBridge([pairingRow], 'pair-1'));
    await tick({
      identity: bridgeId,
      instance: 'inst-1',
      network,
      state,
      inbox: {
        async take() {
          return [
            {
              key: 'deferred-lab-1',
              object: { seq: 1 },
              raw: { mediaType: 'application/json', text: '{"seq":1}' },
              receivedAt: at,
            },
          ];
        },
      },
      codec: deferringCodec,
      foreignKeeps: 'Lab keeps original records.',
      backupWindowDays: 30,
      now: () => clock,
    });

    assert.equal((await state.deferred()).length, 1);

    // 2. Patient disconnects: sends revoked assertion + erasure_request together in one tick.
    clock += 1000;
    const at2 = new Date(clock).toISOString();
    const revokeRow = signAssertion(
      { id: ulid(clock), deviceId: patientId.deviceId, occurredAt: at2, recordedAt: at2 },
      {
        claim: 'revoked',
        refs: [{ role: 'subject', to: pairingId, kind: 'entry' }],
        validFrom: at2,
      },
      patientId.secretKey,
    );
    clock += 1;
    const erasureReq = createErasureRequest(
      patientId,
      { peer: bridgeKey, scope: { deviceIds: [patientId.deviceId] } },
      clock,
    );
    await patientInboundBox.deposit(
      await sealRowsToBridge([revokeRow, erasureReq], 'unpair-erase-1'),
    );

    const report = await tick({
      identity: bridgeId,
      instance: 'inst-1',
      network,
      state,
      inbox: {
        async take() {
          return [];
        },
      },
      codec: deferringCodec,
      foreignKeeps: 'Lab keeps original records.',
      backupWindowDays: 30,
      now: () => clock,
    });

    assert.equal(report.erasures.answered, 1);
    assert.equal(await state.patientOf(SUBJECT), undefined);
    assert.equal(
      (await state.deferred()).length,
      0,
      'deferred lab data for the erased patient must be purged even when revoked and erasure_request arrive together',
    );
  });

  it('drops deferred items when the revocation arrives a run before the erasure_request', async () => {
    let clock = 1_700_000_000_000;
    const state = createMemoryState();
    const intakeBox = createMemoryMailbox();
    const patientInboundBox = createMemoryMailbox();
    const patientOutboxBox = createMemoryMailbox();

    const network: BridgeNetwork = {
      async publish() {},
      async addressOf() {
        return addressOf(patientId);
      },
      depositTo: () => patientOutboxBox,
      inbound(patients) {
        return patients.includes(patientKey) ? [intakeBox, patientInboundBox] : [intakeBox];
      },
    };

    const deferringCodec: Codec<{ seq: number }> = {
      decode() {
        return { outcome: 'defer', reason: 'waiting for companion observations', subject: SUBJECT };
      },
    };

    // 1. Pair via assertion
    const code = await offerPairing({
      bridgeKey,
      subject: SUBJECT,
      state,
      expiresAt: clock + 86_400_000,
    });
    const pairingId = ulid(clock);
    const at = new Date(clock).toISOString();
    const pairingRow = signAssertion(
      { id: pairingId, deviceId: patientId.deviceId, occurredAt: at, recordedAt: at },
      bridgePairingAssertion({ bridgeKey, subject: SUBJECT, code, validFrom: at }),
      patientId.secretKey,
    );
    await intakeBox.deposit(await sealRowsToBridge([pairingRow], 'pair-1'));
    await tick({
      identity: bridgeId,
      instance: 'inst-1',
      network,
      state,
      inbox: {
        async take() {
          return [
            {
              key: 'deferred-lab-1',
              object: { seq: 1 },
              raw: { mediaType: 'application/json', text: '{"seq":1}' },
              receivedAt: at,
            },
          ];
        },
      },
      codec: deferringCodec,
      foreignKeeps: 'Lab keeps original records.',
      backupWindowDays: 30,
      now: () => clock,
    });

    assert.equal((await state.deferred()).length, 1);

    // 2. Patient disconnects: sends revoked assertion + erasure_request together in one tick.
    clock += 1000;
    const at2 = new Date(clock).toISOString();
    const revokeRow = signAssertion(
      { id: ulid(clock), deviceId: patientId.deviceId, occurredAt: at2, recordedAt: at2 },
      {
        claim: 'revoked',
        refs: [{ role: 'subject', to: pairingId, kind: 'entry' }],
        validFrom: at2,
      },
      patientId.secretKey,
    );
    clock += 1;
    const erasureReq = createErasureRequest(
      patientId,
      { peer: bridgeKey, scope: { deviceIds: [patientId.deviceId] } },
      clock,
    );
    await patientInboundBox.deposit(await sealRowsToBridge([revokeRow], 'r1'));
    await tick({
      identity: bridgeId,
      instance: 'inst-1',
      network,
      state,
      inbox: {
        async take() {
          return [];
        },
      },
      codec: deferringCodec,
      foreignKeeps: 'k',
      backupWindowDays: 30,
      now: () => clock,
    });
    await intakeBox.deposit(await sealRowsToBridge([erasureReq], 'e2'));

    const report = await tick({
      identity: bridgeId,
      instance: 'inst-1',
      network,
      state,
      inbox: {
        async take() {
          return [];
        },
      },
      codec: deferringCodec,
      foreignKeeps: 'Lab keeps original records.',
      backupWindowDays: 30,
      now: () => clock,
    });

    assert.equal(report.erasures.answered, 1);
    assert.equal(await state.patientOf(SUBJECT), undefined);
    assert.equal(
      (await state.deferred()).length,
      0,
      'deferred lab data for the erased patient must be purged even when revoked and erasure_request arrive together',
    );
  });

  it('lets another person pair the subject in the run its pairing is revoked', async () => {
    const clock = 1_700_000_000_000;
    const at = new Date(clock).toISOString();
    const state = createMemoryState();
    const box = createMemoryMailbox();
    const other = identityFromSeed('patient-dev-2', new Uint8Array(32).fill(43));
    const otherKey = bytesToHex(other.publicKey);
    const network: BridgeNetwork = {
      async publish() {},
      async addressOf() {
        return addressOf(patientId);
      },
      depositTo: () => createMemoryMailbox(),
      inbound: () => [box],
    };
    const code1 = await offerPairing({
      bridgeKey,
      subject: SUBJECT,
      state,
      expiresAt: clock + 9e7,
    });
    const id1 = ulid(clock);
    const pairRow = (who: typeof patientId, id: string, code: string) =>
      signAssertion(
        { id, deviceId: who.deviceId, occurredAt: at, recordedAt: at },
        bridgePairingAssertion({ bridgeKey, subject: SUBJECT, code, validFrom: at }),
        who.secretKey,
      );
    const run = () =>
      tick({
        identity: bridgeId,
        instance: 'i',
        network,
        state,
        inbox: {
          async take() {
            return [];
          },
        },
        codec: { decode: () => ({ outcome: 'refuse', reason: '' }) } as never,
        foreignKeeps: 'k',
        backupWindowDays: 30,
        now: () => clock,
      });
    await box.deposit(await sealRowsToBridge([pairRow(patientId, id1, code1)], 'a'));
    await run();
    assert.equal(await state.patientOf(SUBJECT), patientKey);
    const code2 = await offerPairing({
      bridgeKey,
      subject: SUBJECT,
      state,
      expiresAt: clock + 9e7,
    });
    const revoke = signAssertion(
      { id: ulid(clock + 1), deviceId: patientId.deviceId, occurredAt: at, recordedAt: at },
      { claim: 'revoked', refs: [{ role: 'subject', to: id1, kind: 'entry' }], validFrom: at },
      patientId.secretKey,
    );
    await box.deposit(await sealRowsToBridge([revoke], 'b'));
    const parts: Uint8Array[] = [];
    for await (const p of sealForMailbox(
      other,
      addressOf(bridgeId),
      (async function* () {
        yield {
          type: MESSAGE_TYPE.batch,
          body: {
            deviceId: other.deviceId,
            after: null,
            rows: [pairRow(other, ulid(clock + 2), code2)],
          },
        } as Message;
        yield { type: MESSAGE_TYPE.done } as Message;
      })(),
      'c',
    ))
      parts.push(p);
    await box.deposit(concatBytes(parts));
    await run();
    await run();
    assert.equal(await state.patientOf(SUBJECT), otherKey, "the second person's pairing was lost");
  });

  it('records an erasure as owed before its receipt is sent, and sends the same list again', async () => {
    const state = createMemoryState();
    await state.pair(SUBJECT, patientKey);
    await state.remember('fhir:Observation/obs-1', ['row-1'], patientKey);

    assert.deepEqual((await state.forget(patientKey, 'request-1')).rowIds, ['row-1']);
    assert.equal(await state.rowsFor('fhir:Observation/obs-1'), undefined);
    assert.deepEqual(await state.patients(), [], 'no longer paired, so may not deposit');
    assert.deepEqual(await state.heardFrom(), [patientKey], 'still read, for the request');
    assert.deepEqual((await state.forget(patientKey, 'request-1')).rowIds, ['row-1']);

    await state.markAnswered('request-1');
    assert.deepEqual(await state.heardFrom(), []);
  });
});
