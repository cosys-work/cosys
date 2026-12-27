---
name: cosys-bridge
description: Bring records from a foreign system (FHIR, CSV, a lab export) into one patient mailbox with @cosys/bridge. Use when writing a codec or inbox for a new source, running the bridge as a service, or pairing a person with an outside id.
---

# @cosys/bridge

A bridge takes items from a foreign system, turns each into signed rows and leaves them in the
mailbox of the one person they are about. It runs on a server. It never runs on a phone.

A new source needs two parts: a codec, which translates, and an inbox, which fetches.

## The codec

```ts
import { keepForeign, type Codec } from '@cosys/bridge/codec';
import { registerImportShapes } from '@cosys/record/bridge';
import { originOf } from '@cosys/record/protocols';
import { z } from 'zod';

registerImportShapes('example', {
  example_reading: z.strictObject({ value: z.number(), unit: z.string() }),
});

interface Reading {
  readonly subject: string; // who it is about, as the source names them
  readonly id: string;
  readonly value: number;
  readonly unit: string;
  readonly takenAt: string;
  readonly final: boolean;
}

const codec: Codec<Reading> = {
  decode(item) {
    const reading = item.object;
    if (!reading.final)
      return { outcome: 'defer', reason: 'not final yet', subject: reading.subject };
    const origin = originOf('csv', `site-1/${reading.id}`);
    if (origin === null) return { outcome: 'refuse', reason: 'no usable identifier' };
    return {
      outcome: 'write',
      subject: reading.subject,
      rows: [
        {
          kind: 'bridge:import' as const,
          occurredAt: reading.takenAt,
          body: {
            refs: [{ role: 'origin', to: origin, kind: 'origin' as const }],
            as: 'example_reading',
            body: { value: reading.value, unit: reading.unit },
            foreign: keepForeign(item.raw), // the original is kept beside the translation
          },
        },
      ],
    };
  },
};
```

## Run it

```ts
import { listInbox, type Received } from '@cosys/bridge/inbox';
import { runOnce } from '@cosys/bridge/loop';
import { createOutbox } from '@cosys/bridge/outbox';
import { createMemoryState } from '@cosys/bridge/state';
import { bytesToHex, randomKey } from '@cosys/crypto';
import { addressOf, createMemoryMailbox, identityFromSeed } from '@cosys/peer';

const received = (reading: Reading): Received<Reading> => ({
  key: reading.id,
  object: reading,
  raw: { mediaType: 'application/json', text: JSON.stringify(reading) },
  receivedAt: '2026-10-22T10:00:00+05:45',
});
const base = { value: 5.4, unit: 'mmol/L', takenAt: '2026-10-21T08:00:00+05:45', final: true };

const patient = identityFromSeed('patient-phone', randomKey());
const mailbox = createMemoryMailbox();
const state = createMemoryState();
await state.pair('csv:site-1/17', bytesToHex(patient.publicKey), 'the-pairing-row');

const run = (readings: Reading[]) =>
  runOnce({
    codec,
    state,
    inbox: listInbox(readings.map(received)),
    outbox: createOutbox({
      identity: identityFromSeed('bridge-1', randomKey()),
      instance: 'site-1',
      addressOf: async () => addressOf(patient),
      depositTo: () => mailbox,
    }),
    now: () => Date.parse('2026-10-22T04:30:00Z'),
  });

await run([
  { ...base, id: 'r1', subject: 'csv:site-1/17' },
  { ...base, id: 'r2', subject: 'csv:site-1/99' }, // nobody has paired with this id yet
]);
// => { written: 1, rows: 1, duplicate: 0, deferred: 1, refused: 0 }

(await run([{ ...base, id: 'r1', subject: 'csv:site-1/17' }])).duplicate; // => 1
(await mailbox.collect()).length; // => 1
```

In production, use `openFileState`, `createBridgeNetwork` and `tick` from `@cosys/bridge/service/*`.
The README shows the whole service.

## Rules

- Import by subpath. There is no root import.
- Return `defer` for something that may become readable, and `refuse` for something that never will.
- Give every row an origin. It is what stops a second import of the same item.
- Never guess who an item is about. Only a pairing the patient signed links a subject to a person.
- Log the counts that `runOnce` returns, never an item's content or a pairing code.
- Keep the bridge's seed and addresses in its environment. The package has none built in.

More: [README](../../README.md).
