# Reference

Every name in InQ, by what it is for. A test holds this page to the package. The types say the rest, and an editor shows them with their descriptions.

## Open

| Name                    | What it is                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `openFolder(folder, o)` | From `@cosys/inq/node`. Opens an encrypted database in a folder, with `key`, `kinds` and `signer`. Has `close()`. |
| `InQ`                   | `InQ.open(o)` opens one over an engine. With a `vault` it is a `SealedLog`, and without one a `Log`.              |
| `InQError`              | What is thrown when something is refused. Its `name` is `PenError`.                                               |
| `NOT_YET`               | What a `door` gives for a record that has to wait.                                                                |
| `signerOf(secretKey)`   | A `Signer` from an Ed25519 secret key.                                                                            |

What `InQ.open` takes:

| Option              | What it is                                                                              |
| ------------------- | --------------------------------------------------------------------------------------- |
| `engine`            | Required. Where records are kept.                                                       |
| `vault`             | Where the keys of records are kept. Without it nothing can be forgotten.                |
| `door`              | Required. Judges each record: `null`, a reason, or `NOT_YET`.                           |
| `...kindsOf(kinds)` | What records hold. Required with a vault.                                               |
| `signer`            | Who writes here. Without it the database is only read and synced.                       |
| `copies`            | A second engine on this device, which makes opening and searching quick.                |
| `memory`            | Bytes to keep in memory. 64 MB when left out.                                           |
| `interest`          | What to take from others: `{ concepts }`, or `{ targets }` for what points at some ids. |
| `stolen`            | A `StolenKeys`.                                                                         |
| `member`            | Whether a key may act for an owner, such as a group.                                    |
| `nativeCheck`       | The platform's own check of a signature, which is quicker.                              |

`openFolder` takes `key` and `kinds`, and `signer`, `door`, `interest`, `member`, `nativeCheck`, `memory` and `stolen` when you want them.

What an open database does:

| Method                                                    | What it does                                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `append(drafts)`                                          | Saves records, all or none, and gives their ids. `records` is easier.                                |
| `scan({ concepts, entities, ids, ranges })`               | The records that match, raw.                                                                         |
| `explain(id)`                                             | What became of one record.                                                                           |
| `redact(ids, { stamp })`                                  | Forgets records. Gives `moved`, `left` and `kept`.                                                   |
| `move(ids, { stamp, to })`, `handover`, `handed`          | Gives the key of a record to another owner.                                                          |
| `erasure(ids)`                                            | What is erased and what remains. `receiptOf` uses it.                                                |
| `sync(mailbox, reached?, o?)`                             | Levels a person's devices, records and keys.                                                         |
| `push(remote)`, `pull(source, place?, o?)`, `served()`    | Passes records without keys.                                                                         |
| `keys(ids)`, `accept(keys)`                               | Hands out the keys of records, and takes them in.                                                    |
| `backUp(backup, at)`, `restore(backup, at?)`              | Copies the records with their keys, and brings them back.                                            |
| `snapshot(name)`, `snapshots()`, `point()`, `asOf(point)` | Names a point, and reads the past.                                                                   |
| `onChange(f)`                                             | Calls `f` after each change. Gives a function that stops it.                                         |
| `signedBy(key)`                                           | The records by one key, in `counts` and `unsettled`.                                                 |
| `warm()`                                                  | Opens one more tile into `copies`, and says whether there may be more.                               |
| `cut(concept)`                                            | Packs small tiles into large ones.                                                                   |
| `verify()`                                                | Checks every record held against its signature.                                                      |
| `settle()`                                                | Destroys again every key that should be gone. Call it after an error, or when `member` learned more. |

## Kinds and records

| Name                         | What it is                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `kind(concept, o)`           | Defines a kind, with `body` and `samples`. Options are below.                                                       |
| `kindsOf(kinds)`             | What `InQ.open` needs of them.                                                                                      |
| `records(db, Kind)`          | Writes and reads one kind: `add`, `addAll`, `replace`, `latest`, `latestSince`, `history`, `all`, `value`, `watch`. |
| `parts({ … })`               | An archetype that merges each part its own way.                                                                     |
| `versioned(archetype)`       | An archetype whose records replace each other.                                                                      |
| `describedKinds(kinds)`      | What to save of your kinds, for a test.                                                                             |
| `changedKinds(kinds, saved)` | What differs from what was saved, in words.                                                                         |

Options of `kind`: `body`, a schema; `samples`, what it takes and refuses; `archetype`, how its records merge; `shape`, fields to pack, as `{ degrees: 'real' }` or `{ v: { cells: 'f32', size: 384 } }`;
`agentic`, for text that a model reads or wrote; `plain`, for records that are signed and not encrypted, **which can never be forgotten**; `dropsUnknown`, to leave out fields that the schema does not know in
place of refusing them; `describes`, a JSON Schema where the schema has none.

## Ask

| Name                                | What it gives                                                            | Standing |
| ----------------------------------- | ------------------------------------------------------------------------ | -------- |
| `containing(db, concept, pattern)`  | records whose body holds the pattern                                     | settled  |
| `versions(db, { concept, entity })` | every version of an entity, raw                                          | settled  |
| `heads(db, { concept, entity })`    | those that nothing replaced                                              | as held  |
| `points(db, q)`                     | every number of a series                                                 | settled  |
| `buckets(db, q)`                    | count, least and greatest for each stretch of time                       | settled  |
| `means(db, q)`                      | the same with the mean                                                   | as held  |
| `latest(db, q)`                     | the last number of each entity                                           | as held  |
| `within(db, q)`                     | vectors at most `distance` away                                          | settled  |
| `nearest(db, q)`                    | the `k` nearest vectors                                                  | as held  |
| `paths(db, { from, along, worth })` | what each place that links lead to is worth                              | by worth |
| `flatFrontier(db, { concept })`     | the latest of every entity as a flat table                               | as held  |
| `csvOf(flat)`                       | that table as CSV                                                        |          |
| `exported(db, q, 'csv')`            | the same as a file with a name, or `'parquet'`                           | as held  |
| `Sql`                               | SQL over the records: `ask`, `judge`, `follow`, `why`, `derive`, `ready` | it says  |

The worth of a path is `REACHED`, `SHORTEST`, `WIDEST`, `ROUTE`, `TOTAL` or `WHY`.

How to read what `derive` gave:

| Name                        | What it is                                                        |
| --------------------------- | ----------------------------------------------------------------- |
| `readAs(found, reading)`    | what each row is worth                                            |
| `COUNTED`                   | in how many ways a row comes about                                |
| `SETS`                      | each least set of records that gives it                           |
| `trusting(authors)`         | whether it is there for who takes only what these wrote           |
| `levelOf(found, order, of)` | how closed each row is                                            |
| `levels(order)`             | the ring behind `levelOf`, for a reading of your own              |
| `MIN_SUM`                   | a ring that adds along a way and takes the least of the ways      |
| `MAX_MIN`                   | one that takes the least along a way and the greatest of the ways |
| `SUM_PRODUCT`               | one that multiplies along a way and adds the ways                 |

## Tables

| Name                  | What it is                                                          |
| --------------------- | ------------------------------------------------------------------- |
| `VersionedTables`     | SQLite tables of every version, kept up by `follow()`               |
| `versionedReads(o)`   | the same from a PrismQL schema, with typed reads in `offers`        |
| `tablesOf(schema)`    | the tables that a schema gives, to change before you hand them over |
| `drizzleWith(sqlite)` | From `@cosys/inq/drizzle`: offers Drizzle.                          |
| `prismaWith(client)`  | From `@cosys/inq/prisma`: offers Prisma.                            |
| `prismaViews(schema)` | From `@cosys/inq/prisma`: the views for Prisma's schema file.       |

## Where it is kept

| Name                              | What it is                                |
| --------------------------------- | ----------------------------------------- |
| `sqlEngine({ dialect, run })`     | SQLite or DuckDB                          |
| `pgEngine({ run })`               | Postgres                                  |
| `kvEngine(kv)`                    | RocksDB, or another ordered store         |
| `memoryEngine()`                  | memory, for tests                         |
| `engineSql(dialect)`              | the statements that make the table        |
| `encryptedEngine({ under, key })` | any engine, with only ciphertext below it |
| `copyStore(from, to)`             | copies a database to another engine       |
| `sqlVault({ run })`               | a vault in SQLite                         |
| `vaultSql()`                      | its statements, for every connection      |
| `encryptedVault({ under, key })`  | any vault, encrypted                      |
| `memoryVault()`                   | memory, for tests                         |

## Share

| Name                                 | What it is                                                                                          |
| ------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `Mailbox`                            | `new Mailbox(keeper, key)` passes records with their keys between a person's devices                |
| `couchKeeper({ fetch, url })`        | a mailbox's store in CouchDB                                                                        |
| `s3Keeper({ fetch, url, prefix })`   | one in S3                                                                                           |
| `folderKeeper(folder)`               | From `@cosys/inq/node`: one in a folder, for backups.                                               |
| `memoryKeeper()`                     | one in memory, for tests                                                                            |
| `couchRemote({ fetch, url })`        | a place for records without keys, in CouchDB                                                        |
| `s3Remote({ fetch, url, prefix })`   | one in S3                                                                                           |
| `memoryRemote()`                     | one in memory, for tests                                                                            |
| `encrypted(remote, key)`             | any remote, whose keeper then reads nothing                                                         |
| `Groups`                             | who belongs to a group, and as of when: `learn`, `now`, `mayWrite`, `mayManage`, `epoch`, `orderOf` |
| `changeOf(epoch, changes)`           | the refs of a record that changes a group, with `adds`, `manages` and `removes`; `null` begins one  |
| `inEpoch(epoch)`                     | the refs by which a record names the group as its author knew it                                    |
| `MEMBERSHIP`                         | the concept of a change to a group                                                                  |
| `devicesOf(groups, group, stolen)`   | who belongs now, for a mailbox with a key for each device                                           |
| `StolenKeys`                         | the keys that were reported stolen                                                                  |
| `reportOf(key, { counts, refuses })` | the refs of the records that report one                                                             |
| `STOLEN_KEY`, `STOLEN`               | the concept of a report, and the role that names the key                                            |

## Back up and erase

| Name                           | What it is                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| `Backup`                       | `new Backup(keeper, key, { days })`: `list`, `check`, and what `backUp` and `restore` take |
| `BACKUP_DAYS`                  | 31, how many days a backup keeps what was erased unless told otherwise                     |
| `receiptOf(db, ids, o)`        | a receipt for a request to erase, to append                                                |
| `ErasureReceipt`               | the kind of a receipt, for `kindsOf`                                                       |
| `ERASURE_RECEIPT`              | its concept                                                                                |
| `ANSWERS`, `ERASED`, `REMAINS` | the roles on a receipt: the request, what is gone, and what is not                         |

## Large records

| Name                          | What it is                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `withDiffs(Kind)`             | the same kind, whose new versions may hold only what changed                         |
| `diffRecords(db, Kind)`       | writes and reads one: `add`, `replace`, `latest`, `history`, `frames`                |
| `frame(frames, at)`           | the numbers of one version                                                           |
| `stacked(frames)`             | all versions as one array                                                            |
| `changedLeaves(frames, a, b)` | the parts that may differ between two versions                                       |
| `diffOf(old, next)`           | what changed, or `null` when that is as large as the whole                           |
| `withDiff(old, diff)`         | the next body                                                                        |
| `isDiff(body)`                | whether a body holds only what changed                                               |
| `WHOLE_VERSION`, `WHOLE_OF`   | the concept of a record that keeps a version readable after an erasure, and its role |

## Agents

| Name            | What it is                                                                         |
| --------------- | ---------------------------------------------------------------------------------- |
| `agentTools(o)` | read-only tools for a model, over `log`, `concepts` and, if you like, one `entity` |
