/**
 * InQ: a database written in ink and read with queries. It is the part of PenLog whose names and
 * answers are promised not to change before InQ 2.0.0. What PenLog is still trying out is not here.
 *
 * @module
 */
// Open. An `InQ` is a `PenLog`, so either package opens what the other wrote.
export { PenLog as InQ } from '@cosys/penlog';
export { PenError as InQError } from '@cosys/meta';
// What a door says of a record that has to wait.
export { NOT_YET } from '@cosys/penlog';
// Where it is kept.
export { copyStore, encryptedEngine, engineSql, kvEngine, memoryEngine, pgEngine, sqlEngine, } from '@cosys/penlog';
export { encryptedVault, memoryVault, signerOf, sqlVault, vaultSql, } from '@cosys/penlog';
// What a record holds.
export { changedKinds, describedKinds, kind, kindsOf, } from '@cosys/penlog';
// Write, and read one thing.
// How the records of one thing merge. `parts` is meta's `product`, a name PenLog also has for arrays.
export { product as parts, versioned } from '@cosys/meta';
export { records, } from '@cosys/penlog';
// Share.
export { couchRemote, encrypted, memoryRemote, s3Remote, } from '@cosys/penlog';
// Level a person's devices, each with a key of its own, and shut out one that is lost.
export { changeOf, couchKeeper, devicesOf, Groups, inEpoch, Mailbox, MEMBERSHIP, memoryKeeper, s3Keeper, } from '@cosys/penlog';
export { reportOf, STOLEN, STOLEN_KEY, StolenKeys } from '@cosys/penlog';
// Back up, and answer a request to erase.
export { Backup, BACKUP_DAYS } from '@cosys/penlog';
export { ANSWERS, ERASED, ERASURE_RECEIPT, ErasureReceipt, receiptOf, REMAINS, } from '@cosys/penlog';
export { WHOLE_OF, WHOLE_VERSION } from '@cosys/penlog';
export { containing, heads, versions } from '@cosys/penlog';
export { buckets, latest, means, points, } from '@cosys/penlog';
export { nearest, within } from '@cosys/penlog';
export { Sql, } from '@cosys/penlog';
export { csvOf, exported, flatFrontier, } from '@cosys/penlog';
export { agentTools, } from '@cosys/penlog';
// Versions that hold only what changed, and every version of a list of numbers as tensors.
export { diffOf, diffRecords, isDiff, withDiff, withDiffs, } from '@cosys/penlog';
export { changedLeaves, frame, stacked } from '@cosys/penlog';
// Tables of versions in SQLite, to read with SQL, Drizzle or Prisma.
export { tablesOf, VersionedTables, versionedReads, } from '@cosys/penlog';
// Why an answer holds: the ways to a row, or along links, read through a semiring.
export { COUNTED, levelOf, levels, MAX_MIN, MIN_SUM, readAs, SETS, SUM_PRODUCT, trusting, } from '@cosys/penlog';
export { paths, REACHED, ROUTE, SHORTEST, TOTAL, WHY, WIDEST, } from '@cosys/penlog';
