---
name: cosys-penlog
description: Keep records in an append-only database with @cosys/penlog, on Postgres, SQLite, DuckDB or RocksDB, shared through CouchDB or S3. Use when storing signed and encrypted records that devices write offline, syncing them through a server that cannot read them, merging what was written apart, asking SQL that no later record takes back, redacting a record by destroying its key, backing up, shutting out a lost device or a stolen key, reading versions, time series, JSON, vectors, embeddings, arrays or tensors, keeping files, giving an agent tools to ask a log, or using the crate cosys-penlog.
---

# @cosys/penlog

Records are added and never changed. A correction is a new record, and an erasure destroys a record's key. Devices that hold the same records
and keys give the same answers, whichever came first.

Read the `standing` of an answer before its value. `settled` is never taken back. `as-held` is true of what this device holds, and a later record may change it.

## Read what the work needs

| The work                                                                            | File                                 |
| ----------------------------------------------------------------------------------- | ------------------------------------ |
| Queries: content, time series, vectors, arrays, links, reports, SQL, agent tools    | [reading.md](references/reading.md)  |
| Sharing with other people, snapshots, comparing, taking only some, images and files | [sharing.md](references/sharing.md)  |
| One person's devices, groups, lost devices, stolen keys, backup, erasure            | [keys.md](references/keys.md)        |
| Sums, sets and other values that merge, corrections, large records, changing a kind | [merging.md](references/merging.md)  |
| The Rust crate                                                                      | [rust.md](references/rust.md)        |
| A record is missing, an error, or it is slow                                        | [trouble.md](references/trouble.md)  |
| Looking a name up, or writing an engine or a reader of your own                     | [names.md](references/names.md)      |

If these files were not copied with this one, they are in
[the repository](https://github.com/cosys-work/cosys/tree/main/packages/penlog/skills/cosys-penlog/references).

## Start here: a sealed log

Use a sealed log for anything about a person, and whenever in doubt. Every record is signed, and encrypted under a key of its own. In Node 22.13
or later `openFolder` keeps the log and its vault of keys in two encrypted files.

```ts
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { kind, records, signerOf } from '@cosys/penlog';
import { openFolder } from '@cosys/penlog/node';
import { z } from 'zod'; // or Valibot, ArkType or Effect: any standard schema

// What a record of this kind holds, with samples of what it takes and refuses.
const Reading = kind('reading@1', {
  body: z.object({ degrees: z.number(), place: z.string() }),
  samples: [{ degrees: 20.5, place: 'roof' }, { degrees: 'warm' }],
});
const ana = signerOf(generateSigningKey()); // both keys from the system's keystore in a real program
const folder = mkdtempSync(join(tmpdir(), 'readings-'));
const log = await openFolder(folder, { key: randomBytes(32), signer: ana, kinds: [Reading] });

const readings = records(log, Reading);
const first = await readings.add({
  entity: 'sensor:1',
  stamp: 1,
  body: { degrees: 21, place: 'roof' },
});
await readings.replace({ entity: 'sensor:1', stamp: 2, body: { degrees: 19, place: 'roof' } });
await readings.add({ entity: 'sensor:1', body: { degrees: 'hot', place: 'roof' } as never }); // throws PenError

const now = await readings.latest('sensor:1');
now.value?.body.degrees; // => 19
now.standing; // => 'as-held'
(await readings.history('sensor:1')).value.length; // => 2
```

`openFolder` takes only what its own `signer` wrote. To take other people's records, pass a `door`: a function that gets each record, written here or
pulled, and gives `null` or the reason it is refused. The signature holds by then, so it says only whether that key may write.

Somewhere else than Node, call `PenLog.open` and bring the driver:

```ts
import { kindsOf, memoryEngine, memoryVault, PenLog } from '@cosys/penlog';

const phone = await PenLog.open({
  engine: memoryEngine(), // sqlEngine({ dialect: 'sqlite', run }), pgEngine({ run }) or kvEngine(store)
  vault: memoryVault(), // sqlVault({ run }), in a SQLCipher file of its own. Without a vault the log is plain
  copies: memoryEngine(), // opened tiles, encrypted: a third store, so that a start is quick
  signer: signerOf(generateSigningKey()),
  door: (r) => (r.author === ana.author ? null : 'not on the roll'),
  ...kindsOf([Reading]),
});
const { taken, place } = await phone.pull(log.served()); // or from couchRemote, s3Remote
taken; // => 2
(await phone.pull(log.served(), place)).taken; // => 0
(await records(phone, Reading).latest('sensor:1')).value; // => null
await phone.accept(await log.keys([...(await log.scan({})).map((r) => r.id)])); // keys travel in secret
(await records(phone, Reading).latest('sensor:1')).value?.body.degrees; // => 19
```

Run the statements of `engineSql(dialect)` and `vaultSql()` first. The README has [an adapter for each engine](https://github.com/cosys-work/cosys/tree/main/packages/penlog/examples/engines.ts).

## Erase

```ts
await log.redact([first], { stamp: 3 });
(await log.explain(first)).state; // => 'redacted'
await phone.pull(log.served(), place);
(await phone.explain(first)).state; // => 'redacted'
(await readings.latest('sensor:1')).value?.body.degrees; // => 19
log.close();
```

The key is destroyed here at once, and on every device that pulls. The concept, author, stamp and refs stay. To take away content for good, redact every
version that holds it, and whatever was made from it.

## Choose

| Question                     | Answer                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Which engine                 | SQLite on phones and in Node. RocksDB bundled with a desktop app. Postgres on a server. DuckDB for analysis. Memory in tests |
| How to change engines        | `copyStore(from, to)`, with nothing writing                                                                             |
| Sealed or plain              | Plain only when nobody may ever ask to erase it and its author need not be proven. It checks no signature               |
| `push` and `pull`, or `sync` | `push` and `pull` between people, and hand over keys yourself. `sync` between one person's devices, and it carries them |
| One log or several           | One for each audience. Whoever can read a log can read all of it                                                        |
| An ordinary table instead    | With one server, one writer and no need for history, it is simpler, faster and far smaller                              |

## Rules

Writing

- Save many records in one `append` or `addAll`, and call `cut` now and then. Each record saved by itself takes 2 to 3 kB of disk.
- Save a fast signal as stretches: one record with a list and a `step`, not a record for each number.
- Give stamps in milliseconds since 1970.
- In a plain log, make an id the hash of the record's content. Otherwise the first record to arrive under an id wins.
- To change a record use `replace`. A kind with a merging `archetype` has none: add another record.
- Never change what a concept accepts. Begin `reading@2`, and read both.
- Give what is made from a record, such as an embedding or a transcript, a `made-from` ref.

Reading

- Show `hidden`, `others`, `redacted`, `moved` and `without` when an answer has them. Those records exist, and it went without them.
- Never turn a deferral of `sql.ask` into an empty result.
- Never decide by which record came first, or by the clock of this device. Other devices would decide otherwise.

Safety

- Never put a name or anything private in a concept, a ref's target or an author's label. They are not encrypted.
- Refuse in `door` any key that is not on the roll. Look at `refused` and `waiting` after each `pull`.
- Mark a kind `plain` only when it holds nothing about a person. It can never be redacted.
- Mark a kind `agentic` when a model reads or wrote its text.
- Before sensitive records go in, set up a recovery key on paper, a key for each device, and a `Backup`: [keys.md](references/keys.md). A stolen signing key can redact what it owns until it is reported.
- Never copy the vault's file, and keep it out of other backups.
- Never log a key, a `fileKey`, or the reason a body was refused if it can hold the body.
- Before an embedder or an agent gets a text, ask whether it may leave the device. Tie an agent's tools to one `entity` when it works for one.

Several programs and versions

- Programs that share a sealed log share its engine, vault and `copies`. RocksDB takes one program at a time.
- Update every device before you use diffs, `plain` kinds or a stolen key's report in a log that devices share.

## Check your work

- `changedKinds(kinds, saved)` gives `[]` in a test, with `saved` from `describedKinds`.
- Two logs in memory that pull from each other in both orders give the same answers.
- A record that the door or the kind has to refuse throws a `PenError`.
- After `redact`, no screen, table, file or model's memory of your own still has the content.

More: [the tutorial](https://github.com/cosys-work/cosys/tree/main/packages/penlog/tutorial/README.md), and [the README](../../README.md) for every name.
