---
name: cosys-record
description: Define record kinds, references, views and signed rows with @cosys/record. Use when adding a new kind of record, reading a row from a peer, deleting or correcting a row, pointing at a foreign id, or deciding what a grant shares.
---

# @cosys/record

A row is added and never changed. A correction is a new row that supersedes the old one, and a
deletion is a row that names what it deletes. This package holds the shapes; storage is yours.

## Register the kinds an app writes

```ts
import { isKind, registerKinds, travelsUnderGrant } from '@cosys/record/kinds';
import { registerRefRoles } from '@cosys/record/refs';

registerKinds('notes', {
  note: { travels: true },
  'notes:title': { travels: true },
  'notes:draft': { travels: false },
});
registerRefRoles('notes', ['replies_to']);

isKind('note'); // => true
travelsUnderGrant('notes:draft'); // => false
travelsUnderGrant('unregistered'); // => false
```

Register once, when the module loads. A row of a kind nobody registered is refused.

## Read a row that arrived

```ts
import { ulid } from '@cosys/crypto/ulid';
import { syncEntrySchema, toWireRow, type SyncEntry } from '@cosys/record/row';
import { isoWithOffset } from '@cosys/record/time';

const now = isoWithOffset(); // the local time and its offset, such as 2026-10-22T14:05:09.123+05:45
const note: SyncEntry = {
  id: ulid(),
  kind: 'note',
  occurredAt: now,
  recordedAt: now,
  deviceId: 'phone-1',
  source: 'manual',
  supersedesId: null,
  targetId: null,
  payload: JSON.stringify({ title: 'Walk', text: 'To the market' }),
};

const received = JSON.stringify(toWireRow(note));
syncEntrySchema.parse(JSON.parse(received)).id === note.id; // => true
syncEntrySchema.safeParse({ ...note, kind: 'unregistered' }).success; // => false
```

## Delete by adding

```ts
import { tombstonePayloadSchema } from '@cosys/record/schema/tombstone';

const tombstone = tombstonePayloadSchema.parse({
  targetId: note.id,
  targetKind: note.kind,
  targetOccurredAt: note.occurredAt,
});
```

## Point at other things

```ts
import { assertRefs, entryRef, normaliseRefs } from '@cosys/record/refs';
import { originOf } from '@cosys/record/protocols';

const refs = normaliseRefs([entryRef('replies_to', note.id)]);
assertRefs(refs); // refuses a role nobody registered or a malformed target

originOf('fhir', 'Observation/123'); // => 'fhir:Observation/123'
originOf('ftp', 'x'); // => null
```

## Share part of a record

```ts
import { registerViews, viewSpec } from '@cosys/record/views';

registerViews('notes', {
  note_titles: {
    reads: 'note',
    writes: 'notes:title',
    make: () => ({
      name: 'note_titles',
      attachments: false,
      project: (row) =>
        row.kind === 'note'
          ? {
              ...row,
              kind: 'notes:title',
              payload: JSON.stringify({ title: JSON.parse(row.payload).title }),
            }
          : null,
    }),
  },
});

viewSpec('note_titles')?.make({}).project(note)?.payload; // => '{"title":"Walk"}'
```

## Sign the same bytes everywhere

```ts
import { canonicalJson } from '@cosys/record/signed';

canonicalJson({ b: 1, a: 2 }); // => '{"a":2,"b":1}'
```

## Fields of your own

Keep what a row says in its `payload`. When a query needs a value as a column, register the field, and
every device that loads the same modality reads and keeps it:

```ts
import { z } from 'zod';
import { registerRowFields } from '@cosys/record/row-fields';

registerRowFields('notes', { pinned: { schema: z.boolean().nullable(), empty: null } });
```

## Rules

- Import by subpath. There is no root import.
- Never update or delete a stored row. Write a superseding row or a tombstone.
- Ids are ULIDs from `@cosys/crypto/ulid`.
- Write times with `isoWithOffset()`, so the local day survives. `localDay()` gives the date.
- Set `travels: false` on anything that must stay on the device.
- Pass a row through `toWireRow` before sending it.

More: [README](../../README.md).
