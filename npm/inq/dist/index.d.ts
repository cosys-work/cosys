/**
 * InQ: a database written in ink and read with queries. It is the part of PenLog whose names and
 * answers are promised not to change before InQ 2.0.0. What PenLog is still trying out is not here.
 *
 * @module
 */
export { PenLog as InQ, type PlainOptions } from '@cosys/penlog';
export { PenError as InQError } from '@cosys/meta';
export { NOT_YET, type DoorAnswer } from '@cosys/penlog';
export type { Log, LogOptions, LogScan, SealedLog, SealedLogOptions } from '@cosys/penlog';
export { copyStore, encryptedEngine, engineSql, kvEngine, memoryEngine, pgEngine, sqlEngine, type Engine, type Entry, type OrderedKv, type PgRunner, type SqlRunner, type SqlValue, } from '@cosys/penlog';
export { encryptedVault, memoryVault, signerOf, sqlVault, vaultSql, type Signer, type Vault, } from '@cosys/penlog';
export { changedKinds, describedKinds, kind, kindsOf, type Described, type DraftOf, type Kind, type RecOf, type Schema, } from '@cosys/penlog';
export { product as parts, versioned, type Archetype } from '@cosys/meta';
export type { Merged } from '@cosys/penlog';
export { records, type Latest, type LatestSince, type Records, type Seen, type Value, } from '@cosys/penlog';
export { couchRemote, encrypted, memoryRemote, s3Remote, type Fetch, type Place, type Pulled, type Remote, } from '@cosys/penlog';
export { changeOf, couchKeeper, devicesOf, Groups, inEpoch, Mailbox, MEMBERSHIP, memoryKeeper, s3Keeper, type Changes, type Device, type Epoch, type Keeper, type Reached, type Synced, } from '@cosys/penlog';
export { reportOf, STOLEN, STOLEN_KEY, StolenKeys } from '@cosys/penlog';
export { Backup, BACKUP_DAYS, type BackedUp, type Restored } from '@cosys/penlog';
export { ANSWERS, ERASED, ERASURE_RECEIPT, ErasureReceipt, receiptOf, REMAINS, type Receipt, } from '@cosys/penlog';
export { WHOLE_OF, WHOLE_VERSION } from '@cosys/penlog';
export type { Among, AsHeld, Json, Readable, Settled } from '@cosys/penlog';
export { containing, heads, versions, type VersionQuery } from '@cosys/penlog';
export { buckets, latest, means, points, type Bucket, type Point, type Points, type Series, } from '@cosys/penlog';
export { nearest, within, type Hit, type Metric, type VectorQuery } from '@cosys/penlog';
export { Sql, type AskOptions, type PlanEngine, type SqlAnswer, type SqlOptions, } from '@cosys/penlog';
export { csvOf, exported, flatFrontier, type ExportQuery, type Flat, type Frontier, } from '@cosys/penlog';
export { agentTools, type ConceptGuide, type FieldGuide, type Tool, type ToolOptions, type ToolResult, } from '@cosys/penlog';
export { diffOf, diffRecords, isDiff, withDiff, withDiffs, type Diff, type DiffOptions, type DiffParts, type DiffRecords, type Path, type Unmade, type Without, } from '@cosys/penlog';
export { changedLeaves, frame, stacked, type Frames } from '@cosys/penlog';
export { tablesOf, VersionedTables, versionedReads, type Offer, type Offered, type RowRunner, type VersionedReads, type VersionedTable, } from '@cosys/penlog';
export type { Column, Table } from '@cosys/penlog';
export { COUNTED, levelOf, levels, MAX_MIN, MIN_SUM, readAs, SETS, SUM_PRODUCT, trusting, type Derivation, type Derived, type DerivedRow, type Origin, type Reading, type Ring, type Unital, } from '@cosys/penlog';
export { paths, REACHED, ROUTE, SHORTEST, TOTAL, WHY, WIDEST, type Link, type Links, type PathQuery, type Route, type Worth, } from '@cosys/penlog';
