# Every name in @cosys/penlog

<!-- Written by `node scripts/penlog-names.mjs --write` from the comments in the source. -->

Look a name up here before you write a helper of your own. The names come from `@cosys/penlog`, unless the line says another entry,
such as `/node`. The types of their options and answers stand under each table.

## Open and keep a log

| Name | What it is |
| --- | --- |
| `PenLog` | The class to open a log with. |
| `closedRows` | All the closed rows of a part, whatever the reason. |
| `copyStore` | Copies a log's whole store into another engine, such as from the one an app came with to one chosen later. |
| `inRanges` | Whether a row's numbers lie in all of these ranges. |
| `MADE_FROM` | The role of a ref to the record that this one was made from: an embedding, a transcript, a small picture. |
| `NOT_YET` | Said by a door of a record that what is held now does not allow, such as before its grant has come. |
| `NotYetError` | A door said `NOT_YET`. |
| `Log` | A log whose records are kept as they are given, neither encrypted nor signed. |
| `KEY_MOVE` | The record that moves a key. |
| `SIGNATURE` | The record that signs a commitment. |
| `SealedLog` | A log whose records are each encrypted under a key of their own and signed, so that one can be redacted and the log still holds together. |
| `memoryEngine` | An engine in memory, for tests and for a log that need not outlive the program. |
| `engineSql` | The table, for a hand-written migration. |
| `sqlEngine` | SQLite or DuckDB, over the table of `engineSql`. |
| `pgEngine` | Postgres, over the table of `engineSql`. |
| `kvEngine` | RocksDB, or any other ordered key-value store. |
| `encryptedEngine` | Any engine, with all it holds encrypted under one key of 32 bytes. |
| `memoryVault` | A vault in memory, for tests. |
| `sqlVault` | SQLite, in a file apart from the log and opened with SQLCipher. |
| `encryptedVault` | Any vault, with its keys and their names encrypted under one key, for a store that cannot encrypt its own file. |
| `vaultSql` | Run on every connection to the vault's file, not once: `secure_delete` belongs to the connection. |
| `signerOf` | Signs with an Ed25519 secret key held in memory, as `generateSigningKey` makes it. |
| `folderKeeper` (`/node`) | A folder to back a log up to, such as one on another disk: `log.backUp(new Backup(folderKeeper(path), key), Date.now())`. |
| `openFolder` (`/node`) | Opens the log in this folder, and makes both when they are not there. |

Types: `OpensPenLog`, `PlainOptions`, `Closed`, `DoorAnswer`, `LogOptions`, `LogScan`, `Lost`, `Named`, `Part`, `Past`, `Place`, `Pulled`, `PullOptions`, `Range`, `Ranges`, `Readable`, `Content`, `Draft`, `Explained`, `Moved`, `SealedLogOptions`, `Verified`, `Entry`, `Engine`, `SqlValue`, `SqlRunner`, `PgRunner`, `OrderedKv`, `Vault`, `NativeCheck`, `Signer`, `FolderOptions`, `FolderLog`.

## Say what a record holds

| Name | What it is |
| --- | --- |
| `kind` | Defines a kind. |
| `kindsOf` | For `PenLog.open`, sealed or not: the reader of these kinds and no others, the columns of each, and which are written open. |
| `changedKinds` | What differs from what was saved, in words, for a test that expects none. |
| `contentOfCodecs` | For `PenLog.open`, sealed or not: a door that reads each concept with its codec, such as `CONCEPTS` of `@cosys/macer`, whose types and checks are written from the Lean spec. |
| `describedKinds` | What to save of these kinds, in a file beside them. |
| `parseWords` | Text that may go to a model, and what was found in it. |
| `ANSWERS` | The role that points from a receipt to the request it answers. |
| `ERASED` | The role that points from a receipt to a record that was erased. |
| `ERASURE_RECEIPT` | The concept of a receipt for a request to erase. |
| `ErasureReceipt` | The kind of a receipt. |
| `receiptOf` | The receipt for a request to erase these records, to append once they were redacted. |
| `REMAINS` | The role that points from a receipt to a record that still says something of an erased one. |

Types: `Schema`, `DraftOf`, `RecOf`, `Kind`, `Described`, `Sample`, `ConceptCodec`, `FoundInWords`, `Words`, `Merged`, `Receipt`.

## Write and read one thing

| Name | What it is |
| --- | --- |
| `records` | The records of a kind in a log that was opened with it (`kindsOf`). |
| `diffRecords` | The records of a kind that `withDiffs` gave, in a log that was opened with it. |
| `withDiffs` | The same kind, whose records may also be diffs. |
| `edited` | The record to append for a change to a row, or `null` when it changes nothing. |
| `containing` | The records of a concept whose body holds the pattern. |
| `heads` | The versions that nothing held here supersedes or ends. |
| `versions` | Every version of an entity, oldest first. |
| `WHOLE_OF` | The role that points from it to that version. |
| `WHOLE_VERSION` | The concept of a version written whole by itself, when what it was made of is about to go. |
| `diffOf` | What changed from `old` to `next`, or `null` when that takes as much room as `next` itself. |
| `isDiff` | Whether a body holds only what changed. |
| `withDiff` | The next body, from the one that the diff was made of. |

Types: `Latest`, `LatestSince`, `Records`, `Seen`, `Value`, `DiffOptions`, `DiffRecords`, `Unmade`, `Without`, `Edit`, `VersionQuery`, `Diff`, `DiffParts`, `Path`.

## Share and back up

| Name | What it is |
| --- | --- |
| `couchKeeper` | The same database as a mailbox, for `SealedLog.sync`. |
| `couchRemote` | A CouchDB database, by its URL. |
| `encrypted` | A remote whose keeper reads neither the tiles nor their content names: it sees how many there are, how large each is and when it came. |
| `memoryRemote` | A remote in memory, for tests and for devices that run in one program. |
| `s3Keeper` | The same bucket as a mailbox, for `SealedLog.sync`. |
| `s3Remote` | A bucket on S3 or a store that speaks it. |
| `Mailbox` | A person's mailbox: a keeper, and the key that the person's devices share or this device's own. |
| `memoryKeeper` | In memory, for tests. |
| `devicesOf` | Who belongs to a group now, less those whose key was reported stolen. |
| `Backup` | Where a log is backed up to, and the key that seals it. |
| `BACKUP_DAYS` | How many days a backup may keep what was erased, unless it is told otherwise. |
| `covers` | Whether `a` takes all that `b` takes. |
| `interestOf` | The interest with its names sorted and each there once, so that one interest has one text. |
| `interestOrder` | How one interest stands to another: `contains` when it takes all that the other takes, and more. |
| `joined` | The least interest that contains both. |
| `orderOf` | How `a` stands to `b`. |
| `differenceOfLargeSets` | Exactly what each of two large sets has that the other lacks. |
| `orderOfLargeSets` | How this large set stands to another device's, as `orderOf` says it. |
| `LargeSet` | A set of ids made ready to be compared. |

Types: `Fetch`, `Remote`, `Tail`, `TileSource`, `Keeper`, `Reached`, `Synced`, `Device`, `BackedUp`, `Restored`, `Interest`, `Lack`, `Takes`, `Order`, `LargeSetHead`, `LargeSetRange`, `LargeSetSource`, `LargeSetDifference`.

## Who may write, and which records count

| Name | What it is |
| --- | --- |
| `MEMBERSHIP` | The concept of a record that begins a group or changes who is in it. |
| `KNOWS` | The role that points from a change to an earlier one its author knew. |
| `ADDS` | The role that points from a change to the key of a new member. |
| `MANAGES` | The role that points from a change to the key of a new member who may change the group too. |
| `REMOVES` | The role that points from a change to the key of someone who is out. |
| `EPOCH` | The role that points from any other record to the changes its author knew. |
| `Groups` | The changes of membership that are known here, and the epochs they make. |
| `changeOf` | The refs of a change to a group as it stood in `from`, or of a new group for `null`. |
| `inEpoch` | The refs by which a record names the epoch its author knows. |
| `reportOf` | The refs of the reports that say a key was stolen, and which of its records count or do not. |
| `STOLEN_KEY` | The concept of a report: a key was stolen, and these of its records count. |
| `STOLEN` | The role that points from a report to the key that was stolen. |
| `StolenKeys` | The reports that are known here. |
| `SEAL` | The concept of a seal: a record that lists which records count and which do not. |
| `STAMP` | The concept of a stamp, by which a key agrees to seals and says what it had seen. |
| `OF` | The role that points from a seal or a stamp to what is sealed: a group's id, or any name agreed ahead. |
| `EXTENDS` | The role that points from a seal to an earlier one of the same, whose lists it takes over. |
| `COUNTS` | The role that points from a seal to a record that counts. |
| `REFUSES` | The role that points from a seal to a record that does not count. |
| `AGREES` | The role that points from a stamp to a seal its author agrees to, and so to all that the seal extends. |
| `SAW` | The role that points from a stamp to a record its author had seen by the stamp's time. |
| `Quorum` | Whose agreement makes a seal count: `need` of the keys in `among`, and more than half of them. |
| `Witnesses` | Who has to have seen a record before leaving it out is held against a seal: `need` of the keys in `among`. |
| `Seals` | The seals that are known here, and what they settle. |
| `sealOf` | The refs of a seal of `of`, on top of what `from` says. |
| `stampOf` | The refs of a stamp: its author has seen these records, and agrees to these seals. |

Types: `Epoch`, `Changes`, `SealedList`, `NewSeal`, `SealRule`, `Said`, `LeftOut`.

## Time series and stretches

| Name | What it is |
| --- | --- |
| `eachNumber` | Tells `found` every number of a record that is of the time asked for. |
| `points` | Every value, oldest first. |
| `buckets` | One bucket for each stretch of time that has a number. |
| `windows` | Buckets with everything a chart needs. |
| `means` | Each bucket's bounds and its mean. |
| `latest` | The last value of each entity, up to `to` when that is given. |
| `changes` | How each value differs from the one before it, entity by entity. |
| `moving` | For each value, the mean of its entity's values in the stretch `over` that ends with it. |
| `matched` | Puts beside each value of one series the latest of another, such as a setting beside a measurement. |
| `Following` | A question that is asked again and again, and gives only what came since. |
| `streamed` | Follows a settled reader of one concept, such as a series that is being recorded: it is given a log that holds only the records it was not given before. |

Types: `Points`, `Series`, `Point`, `Bucket`, `Window`, `Gap`, `WindowQuery`, `Change`, `Match`, `Came`, `Newly`.

## Vectors and searches by meaning

| Name | What it is |
| --- | --- |
| `nearest` | The `k` nearest here. |
| `within` | Every vector at most this far away. |
| `embeddingsFor` | Embeddings for the records of a concept that have none from this model yet. |
| `similar` | The `k` records most like it. |
| `alike` | Every text at most this far away, nearest first. |
| `EMBEDDING` | The concept of a record that holds the vector of a text in another record. |
| `embeddingShapes` | The shape that gives this model's vectors a packed column. |
| `pgVectorSql` | The table, for a hand-written migration, in a schema on the connection's search path. |
| `PgVectors` | Vectors of a plain `Log` copied into Postgres and searched there by pgvector's graph, for more of them than fit in memory. |

Types: `Hit`, `Metric`, `Quick`, `VectorQuery`, `Embedder`, `EmbeddingDraft`, `SearchQuery`, `Found`, `AlikeQuery`, `VectorTable`, `Noted`, `NoteKind`, `Notes`.

## Arrays

| Name | What it is |
| --- | --- |
| `AbsentBlock` | A block lies in pieces that no place given has, and the answer has nowhere to say so. |
| `contracted` | Multiplies the cells of `a` and `b` that meet on the paired axes and adds up over those. |
| `elementwise` | A new array, each cell worked out from the cells at that place. |
| `extremes` | The least and the greatest of the cells in a box, `null` when there is none. |
| `MAX_MIN` | The path whose narrowest step is widest. |
| `MIN_SUM` | Shortest paths: a path's steps are added up, and the shortest one is kept. |
| `product` | Contracts two arrays in the log, reading a share of the paired axes at a time, as `contracted` does in memory. |
| `reduced` | Joins all the cells along these axes, which the answer no longer has. |
| `slice` | The cells inside a box. |
| `SUM_PRODUCT` | Ordinary arithmetic: products added up, as in multiplying matrices. |
| `sums` | The sum along some axes of an array in the log, without holding all of it. |
| `sparse` | The cells of an array that are known, or that are not `rest`. |
| `blockCells` | The cells of a block inside a box, given in the block's own places from 0, or all of them. |
| `isBlock` | Whether a value in a body names a block kept by `putBlock`. |
| `putBlock` | Keeps a block's pieces. |
| `shrunk` | One cell for every `by[0]` by `by[1]` and so on. |
| `smaller` | The blocks of a copy that are not there yet, or that were made from other blocks than are current now. |
| `changedLeaves` | The places of the leaves that may differ between two versions. |
| `frame` | The numbers of one version, by its place among `ids`. |
| `stacked` | All versions as one array of versions by numbers, such as `[time, cells]`. |

Types: `Dense`, `Extremes`, `Grid`, `Pairs`, `Placed`, `Ring`, `Slice`, `Unital`, `SparseBlock`, `BlockOptions`, `BlockRef`, `Shown`, `Smaller`, `Frames`.

## Links

| Name | What it is |
| --- | --- |
| `LogGraph` | Asks a graph engine about a log, after giving it what the log has and it lacks. |
| `memoryGraph` | A graph in memory, for a log whose links fit there, and to hold another engine to. |
| `typedbGraph` | A graph with `create`, which makes the database and what it holds. |
| `TYPEDB_SCHEMA` | What the database holds. |
| `paths` | What every place that can be reached is worth. |
| `REACHED` | Whether there is a path. |
| `ROUTE` | A shortest path itself. |
| `SHORTEST` | The length of the shortest path, which a later link can only make less. |
| `TOTAL` | The products of the weights along each path, added up. |
| `WHY` | Why a place is reached: every least set of records that is enough by itself. |
| `WIDEST` | The narrowest link of the widest path, which a later link can only make more. |

Types: `Followed`, `Graph`, `GraphLink`, `GraphNode`, `Direction`, `GraphQuery`, `TypeDbOptions`, `Link`, `Links`, `PathQuery`, `Route`, `Worth`.

## Files

| Name | What it is |
| --- | --- |
| `enginePieces` | Pieces in the store a log is in, or in another. |
| `fileBytes` | All of a file at once, or a part of it. |
| `filesIn` | Every file that a body names, however deep. |
| `isFile` | Whether a value in a body names a file kept by `putFile`. |
| `MissingPiece` | A piece that no place given has, or has whole. |
| `putFile` | Keeps a file's pieces. |
| `readFile` | A file's bytes, or those from `start` up to but not including `end`, a piece at a time. |
| `sendFile` | Copies the pieces that `to` lacks, still encrypted. |
| `withoutFileKeys` | A body without its files' keys, for a reader that may know of a file and not open it. |

Types: `FileRef`, `Pieces`, `Source`.

## SQL, tables and reports

| Name | What it is |
| --- | --- |
| `Sql` | SQL over the records of a log, as the tables you name. |
| `withViews` | A log with views as concepts of their own, for PrismQL and all it is asked in, such as Prisma's and Drizzle's JSON. |
| `VersionedTables` | The tables of versions of one log. |
| `tablesOf` | A table of versions for each concept of a schema. |
| `versionedReads` | Makes the tables of versions of a schema, to be read through the libraries in `offers`. |
| `csvOf` | CSV by RFC 4180, with the names first. |
| `exported` | The same as a file to keep or send. |
| `flatFrontier` | The latest version of every entity of a concept as one flat table. |
| `parquetOf` | Rows as the bytes of one Parquet file, not compressed. |
| `parquetFiles` | A table's tiles as files, those not in `have`. |
| `writtenBy` | The log as someone sees who takes only what these authors wrote. |
| `COUNTED` | In how many ways a row is derived. |
| `levelOf` | The level each row has by its records: that of the most closed one it needs. |
| `levels` | Of levels from the most open to the most closed: both at once need the more closed one, and a choice only the more open. |
| `readAs` | What each row is worth, in the order of `rows`. |
| `SETS` | Each least set of records that gives the row by itself. |
| `trusting` | Whether someone finds the row who takes only what these authors wrote. |
| `drizzleWith` (`/drizzle`) | Offers Drizzle, with the functions of the program's own copy of it: `offers: { drizzle: drizzleWith(sqlite) }`. |
| `prismaViews` (`/prisma`) | The views of a schema for Prisma's schema file: `HomeVisit` has the versions in force, and `HomeVisitVersions` all of them. |
| `prismaWith` (`/prisma`) | Offers Prisma, with the program's own client: `offers: { prisma: prismaWith(client) }`. |

Types: `SqlRow`, `Batch`, `BatchPart`, `PlanEngine`, `SqlOptions`, `AskOptions`, `SqlAnswer`, `Why`, `Box`, `Each`, `RowRunner`, `VersionedTable`, `Offer`, `Offered`, `VersionedReads`, `ExportQuery`, `Flat`, `FlatType`, `Frontier`, `ParquetFile`, `Derivation`, `Derived`, `DerivedRow`, `Reading`, `Origin`, `DrizzleSqlite`, `DrizzleTables`, `DrizzleOffer`, `PrismaReads`, `PrismaOffer`.

## Tools for an agent

| Name | What it is |
| --- | --- |
| `agentTools` | Read-only tools over a log whose stamps are milliseconds since 1970. |

Types: `FieldGuide`, `ConceptGuide`, `ToolOptions`, `ToolResult`, `Tool`.

## To write a reader, an engine or a store of your own

| Name | What it is |
| --- | --- |
| `cutOf` | Names the set of records an answer was read from: equal on every device that holds the same ones. |
| `existing` | The part for a reader that asks only which records exist: those it cannot read are among them. |
| `lostIn` | The records whose content was redacted, or moved away from here. |
| `only` | The part with only the rows that pass. |
| `shown` | What a column of this type shows of a value. |
| `holds` | Whether a value holds a pattern, as `@>` does in Postgres: each key of an object, each item of a list. |
| `valueAt` | The value at a path of a body, or `undefined`. |
| `bytesOfBase64` | The bytes, or `null` when the text is not the one way to write them. |
| `unfit` | Why a record cannot be kept, or `null`. |
| `plainCopy` | A body's own copy with its keys in order, as `normal` makes it but without the text in between. |
| `packTile` | `encodeTile` for copies that `normal` made for this call alone: it takes them apart. |
| `sizeIn` | About how many bytes a record takes in a tile, given the length of its text. |
| `decodeTile` | Reads a tile. |
| `CELLS` | Kinds of numbers in packed cells, the least byte first as on every device this runs on. |
| `TileError` | Records that cannot be laid out as a tile, bytes that are not one, or a tile that the log names and does not hold. |
| `tileId` | The name of a tile: the SHA-256 of its bytes, in hex. |
| `MOST_DEEP` | A record's body nests at most this many lists and objects in one another. |
| `hasWholeText` | Whether all text in a value, its keys too, is in whole characters. |
| `textOf` | One record's text: keys in order, so equal records are equal text on every engine and device. |
| `normal` | The kernel's own copy of a record, with its keys in order. |
| `encodeTile` | Packs records of one concept, in canonical order: the same set and shape give the same bytes. |
| `Tile` | A decoded tile. |
| `fields` | The fields of a message of a Substrait plan. |
| `fieldOf` | The column a plain field reference names. |
| `plainColumn` | The column that an expression is, or `null` when it is anything more. |
| `judge` | Judges a Substrait plan's bytes. |
| `NotFree` | Why a plan is not free of coordination. |
| `no` | Ends the judging of a plan with a reason. |
| `Message` | A message whose every field is one of `known`; a field not known may change what it means. |
| `text` | A field of a plan read as text. |
| `functionsOf` | The functions a plan names, by the numbers it calls them by. |
| `engineLaws` (`/testing`) | Runs on fresh engines from `open`: a read and a range give what a map in memory gives; a write that names a held key adds nothing at all and throws a `PenError`; writes made at once all arrive or are refused, and never land twice. |
| `remoteLaws` (`/testing`) | Runs on an empty remote: a tile comes back as it was put, putting it again changes nothing, and a list names every one. |
| `graphLaws` (`/testing`) | Runs on fresh graphs from `open`: over random links, with rings, links to records not held and links said twice, every question gets the answer that `memoryGraph` gives, after every tile and also when two tiles are taken at once. |
| `anything` (`/testing`) | For a test whose subject is not what its records hold: takes any content as it comes. |

Types: `Among`, `AsHeld`, `Current`, `Settled`, `Cell`, `Column`, `RowsOf`, `Table`, `Json`, `CellKind`, `Cells`, `ColumnType`, `Shape`, `Shapes`, `EncodedTile`, `Clue`, `Way`, `Join`, `Verdict`, `Read`, `Field`, `LawOptions`.
