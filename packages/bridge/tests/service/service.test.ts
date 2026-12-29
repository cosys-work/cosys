import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex } from '@cosys/crypto';
import {
  addressOf,
  bridgePairingAssertion,
  createMemoryMailbox,
  identityFromSeed,
  MESSAGE_TYPE,
  openFromMailbox,
  sealForMailbox,
  signAssertion,
  type Mailbox,
  type Message,
  type SyncEntry,
} from '@cosys/peer';
import { registerImportShapes } from '@cosys/record/bridge';
import { originOf } from '@cosys/record/protocols';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { keepForeign, type Codec } from '../../src/codec.ts';
import { listInbox, type Received } from '../../src/inbox.ts';
import { createMemoryState } from '../../src/state.ts';
import { openFileState } from '../../src/service/file-state.ts';
import type { BridgeNetwork } from '../../src/service/network.ts';
import { offer, tick } from '../../src/service/tick.ts';

/**
 * A bridge as a service (PLAN M19, the owed half of M19-3 and M19-5): one run collects, pairs,
 * answers erasures, writes and publishes; a code offered opens the intake until it is spent; the
 * state survives a restart.
 */

registerImportShapes('test-service', {
  service_reading: z.strictObject({ value: z.number() }),
});

const bridge = identityFromSeed('bridge-1', new Uint8Array(32).fill(5));
const patient = identityFromSeed('patient-phone', new Uint8Array(32).fill(6));
const PATIENT = bytesToHex(patient.publicKey);
const BRIDGE = bytesToHex(bridge.publicKey);
const SUBJECT = 'csv:lab-a/17';
const NOW = Date.parse('2026-10-22T10:00:00+05:45');

interface Reading {
  readonly subject: string;
  readonly id: string;
  readonly value: number;
}
const codec: Codec<Reading> = {
  decode: (item) => ({
    outcome: 'write',
    subject: item.object.subject,
    rows: [
      {
        kind: 'bridge:import' as const,
        occurredAt: '2026-10-21T08:00:00+05:45',
        body: {
          refs: [
            {
              role: 'origin',
              to: originOf('csv', `lab-a/${item.object.id}`)!,
              kind: 'origin' as const,
            },
          ],
          as: 'service_reading',
          body: { value: item.object.value },
          foreign: keepForeign(item.raw),
        },
      },
    ],
  }),
};
const received = (reading: Reading): Received<Reading> => ({
  key: reading.id,
  object: reading,
  raw: { mediaType: 'text/csv', text: `${reading.id},${reading.value}` },
  receivedAt: '2026-10-22T10:00:00+05:45',
});

/** The estate as the bridge sees it, in memory: mailboxes by owner and scope, the last record. */
function memoryNetwork() {
  const boxes = new Map<string, Mailbox>();
  const box = (name: string) => {
    const existing = boxes.get(name);
    if (existing !== undefined) return existing;
    const made = createMemoryMailbox();
    boxes.set(name, made);
    return made;
  };
  const published: { patients: readonly string[]; offers: readonly { digest: string }[] }[] = [];
  const network: BridgeNetwork = {
    publish: async (patients, offers) => void published.push({ patients, offers }),
    addressOf: async (key) => addressOf(key === PATIENT ? patient : bridge),
    depositTo: (key) => box(`${key}/${BRIDGE}`),
    inbound: (patients) => [
      box(`${BRIDGE}/intake`),
      ...patients.map((key) => box(`${BRIDGE}/${key}`)),
    ],
  };
  return { network, box, published };
}

async function deposit(mailbox: Mailbox, rows: readonly SyncEntry[]) {
  const frames: Message[] = [
    { type: MESSAGE_TYPE.batch, body: { deviceId: patient.deviceId, after: null, rows: [...rows] } },
  ];
  const parts: Uint8Array[] = [];
  for await (const part of sealForMailbox(
    patient,
    addressOf(bridge),
    (async function* () {
      yield* frames;
    })(),
    'test',
  ))
    parts.push(part);
  const blob = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    blob.set(part, at);
    at += part.length;
  }
  await mailbox.deposit(blob);
}

async function rowsIn(mailbox: Mailbox): Promise<SyncEntry[]> {
  const rows: SyncEntry[] = [];
  for (const item of await mailbox.collect()) {
    const delivery = await openFromMailbox(
      patient,
      (async function* () {
        yield item.blob;
      })(),
    );
    for await (const message of delivery.messages) {
      if (message.type === MESSAGE_TYPE.batch) rows.push(...(message.body.rows as SyncEntry[]));
    }
  }
  return rows;
}

const pairingRow = (code: string) =>
  signAssertion(
    {
      id: '01J0000000000000000000000P',
      deviceId: patient.deviceId,
      occurredAt: '2026-10-22T09:59:00+05:45',
      recordedAt: '2026-10-22T09:59:00+05:45',
    },
    bridgePairingAssertion({
      bridgeKey: BRIDGE,
      subject: SUBJECT,
      code,
      validFrom: '2026-10-22T09:59:00+05:45',
    }),
    patient.secretKey,
  );

const run = (
  network: BridgeNetwork,
  state: ReturnType<typeof createMemoryState>,
  items: Received<Reading>[],
) =>
  tick({
    identity: bridge,
    instance: 'estate-1',
    network,
    state,
    inbox: listInbox(items),
    codec,
    foreignKeeps: 'The lab keeps its own record of each test.',
    backupWindowDays: 30,
    now: () => NOW,
  });

describe('a bridge run', () => {
  it('opens the intake with a code, pairs on it, writes the result, and lists the patient', async () => {
    const { network, box, published } = memoryNetwork();
    const state = createMemoryState();
    const code = await offer({
      identity: bridge,
      network,
      state,
      subject: SUBJECT,
      days: 30,
      now: () => NOW,
    });
    expect(published.at(-1)?.offers).toHaveLength(1);

    // A result before anyone paired waits.
    expect(
      (await run(network, state, [received({ subject: SUBJECT, id: 'r1', value: 7.1 })])).loop
        .deferred,
    ).toBe(1);

    // The patient's phone scans the report and deposits through the intake.
    await deposit(box(`${BRIDGE}/intake`), [pairingRow(code)]);
    const report = await run(network, state, []);
    expect(report.pairing.paired).toBe(1);
    expect(report.loop.written).toBe(1);
    expect((await rowsIn(box(`${PATIENT}/${BRIDGE}`))).map((row) => row.kind)).toEqual([
      'bridge:import',
    ]);
    // The code is spent, and the patient may now deposit in their own mailbox.
    expect(published.at(-1)).toEqual({ patients: [PATIENT], offers: [] });
  });
});

describe('the state on disk', () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir !== null) await rm(dir, { recursive: true, force: true });
  });

  it('survives a restart, and is only ever written whole', async () => {
    dir = await mkdtemp(join(tmpdir(), 'bridge-state-'));
    const path = join(dir, 'state.json');
    const first = await openFileState(path);
    await first.pair(SUBJECT, PATIENT, 'assertion-1');
    await first.remember('csv:lab-a/r1', ['row-1'], PATIENT);
    const again = await openFileState(path);
    expect(await again.patientOf(SUBJECT)).toBe(PATIENT);
    expect(await again.rowsFor('csv:lab-a/r1')).toEqual(['row-1']);
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ version: 1 });
  });
});
