# 1. A first log

PenLog is a database that only ever adds. You save a record, and it stays as it was written. A change is another record that names the one it replaces.

```sh
npm install @cosys/penlog @cosys/crypto @cosys/meta zod
```

## Say what a record holds

A kind has a name, a version and a schema. The schema here is [Zod](https://zod.dev). Valibot, ArkType and Effect work as well.

```ts
import { versioned } from '@cosys/meta';
import { kind } from '@cosys/penlog';
import { z } from 'zod';

const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  archetype: versioned('categorical'), // it has versions, so one can replace another
  samples: [{ degrees: 21.5, place: 'roof' }, { degrees: 'warm' }], // one to take, one to refuse
});
```

## Open a folder

In Node 22.13 or later, one call gives you a log that is encrypted and signed. It makes the folder if there is none.

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { signerOf } from '@cosys/penlog';
import { openFolder } from '@cosys/penlog/node';

const folder = mkdtempSync(join(tmpdir(), 'sensors-')); // './data' in a real program
const key = randomBytes(32); // from the system's keystore in a real program
const ana = signerOf(generateSigningKey()); // kept there as well

const log = await openFolder(folder, { key, signer: ana, kinds: [Reading] });
```

There are two secrets. `key` opens the files in the folder. The signing key says who wrote a record, and its public half is the author. Make both once and keep them: without the first nothing in the folder can be read, and without the second your app is a stranger tomorrow.

On a phone, in a browser, or over Postgres or RocksDB, call `PenLog.open` with an engine and a vault in place of `openFolder`. The [README](../README.md#engines) lists them.

## Save and read

```ts
import { records } from '@cosys/penlog';

const readings = records(log, Reading);

await readings.add({ entity: 'sensor:1', body: { degrees: 21, place: 'roof' } });
await readings.replace({ entity: 'sensor:1', body: { degrees: 22, place: 'roof' } });

const now = await readings.latest('sensor:1');
now.value?.body.degrees; // => 22

const before = await readings.history('sensor:1');
before.value.map((r) => r.body.degrees); // => [21, 22]
```

`add` saves a record. `replace` saves one that takes the place of the latest. Neither changes what is there, and `history` has both.

What does not fit the schema is refused, and so is a field that the schema does not know. The reason names it.

```ts
const loose = { degrees: 20, place: 'roof', by: 'ana' };
await readings.add({ entity: 'sensor:1', body: loose }); // throws PenError
```

## Keep a screen up to date

`watch` tells you what to show, and then what each save changes.

```ts
const seen: number[] = [];
const stop = readings.watch(({ shown }) => seen.push(...shown.map((r) => r.body.degrees)));

await readings.add({ entity: 'sensor:2', body: { degrees: 18, place: 'cellar' } });
while (seen.length < 3) await new Promise((done) => setTimeout(done, 5));
stop();
seen; // => [21, 22, 18]
```

`hidden` in the same message names rows to take away, which happens when a record is erased. Handle it from the start.

## Close it

```ts
log.close();
```

## Try it

Open the folder again with the same two secrets, and read the history of `sensor:1`. Then open it with another `key`.

<details><summary>Answer</summary>

```ts
const again = await openFolder(folder, { key, signer: ana, kinds: [Reading] });
(await records(again, Reading).history('sensor:1')).value.length; // => 2
again.close();

await openFolder(folder, { key: randomBytes(32), signer: ana, kinds: [Reading] }); // throws PenError
```

</details>

Next: [Asking questions](02-asking-questions.md)
