/**
 * PenLog, an append-only database. The kernel keeps MACER records in tiles that never
 * change; user space reads them with SQL and the other modes. See the README for a worked example.
 *
 * @module
 */

export * from './kernel/engine.ts';
export * from './kernel/disk.ts';
export * from './kernel/tile.ts';
export {
  couchKeeper,
  couchRemote,
  encrypted,
  memoryRemote,
  s3Keeper,
  s3Remote,
  type Fetch,
  type Remote,
  type Tail,
  type TileSource,
} from './kernel/remote.ts';
export { Backup, BACKUP_DAYS, type BackedUp, type Restored } from './kernel/backup.ts';
export { Mailbox, memoryKeeper, type Keeper, type Reached, type Synced } from './kernel/mailbox.ts';
export type { Clue } from './kernel/filter.ts';
export { PenLog, type OpensPenLog, type PlainOptions } from './kernel/open.ts';
export {
  closedRows,
  copyStore,
  inRanges,
  MADE_FROM,
  NOT_YET,
  NotYetError,
  type Closed,
  type DoorAnswer,
  type Log,
  type LogOptions,
  type LogScan,
  type Lost,
  type Named,
  type Part,
  type Past,
  type Place,
  type Pulled,
  type PullOptions,
  type Range,
  type Ranges,
  type Readable,
} from './kernel/log.ts';
export type { Noted, NoteKind, Notes } from './kernel/notes.ts';
export * from './kernel/members.ts';
export * from './kernel/order.ts';
export * from './kernel/large-sets.ts';
export {
  covers,
  interestOf,
  interestOrder,
  joined,
  type Interest,
  type Lack,
  type Takes,
} from './kernel/interest.ts';
export { WHOLE_OF, WHOLE_VERSION } from './kernel/wholes.ts';
export * from './kernel/vault.ts';
export {
  KEY_MOVE,
  SIGNATURE,
  type Content,
  type Draft,
  type Explained,
  type Moved,
  type SealedLog,
  type SealedLogOptions,
  type Verified,
} from './kernel/sealed.ts';
export * from './kernel/seals.ts';
export { devicesOf, type Device } from './kernel/ring.ts';
export * from './kernel/stolen.ts';
export * from './kernel/kinds.ts';
export type { Merged } from './kernel/archetypes.ts';
export { parseWords, type Found as FoundInWords, type Words } from './kernel/words.ts';
export { signerOf, type NativeCheck, type Signer } from './kernel/signed.ts';
export * from './user/plan.ts';
export {
  ANSWERS,
  ERASED,
  ERASURE_RECEIPT,
  ErasureReceipt,
  receiptOf,
  REMAINS,
  type Receipt,
} from './user/receipts.ts';
export {
  cutOf,
  existing,
  lostIn,
  only,
  shown,
  type Cell,
  type Column,
  type RowsOf,
  type Table,
} from './user/table.ts';
export { edited, type Edit } from './user/edit.ts';
export { withViews, type Each } from './user/views.ts';
export { VersionedTables, type RowRunner, type VersionedTable } from './user/versioned.ts';
export {
  tablesOf,
  versionedReads,
  type Offer,
  type Offered,
  type VersionedReads,
} from './user/reads.ts';
export { Following, streamed, type Came, type Newly } from './user/follow.ts';
export * from './user/sql.ts';
export type { Among, AsHeld, Current, Settled } from './user/answer.ts';
export { holds, type Json } from './user/json.ts';
export {
  AbsentBlock,
  contracted,
  elementwise,
  extremes,
  MAX_MIN,
  MIN_SUM,
  product,
  reduced,
  slice,
  SUM_PRODUCT,
  sums,
  type Box,
  type Dense,
  type Extremes,
  type Grid,
  type Pairs,
  type Placed,
  type Ring,
  type Slice,
  type Unital,
} from './user/arrays.ts';
export {
  paths,
  REACHED,
  ROUTE,
  SHORTEST,
  TOTAL,
  WHY,
  WIDEST,
  type Link,
  type Links,
  type PathQuery,
  type Route,
  type Worth,
} from './user/paths.ts';
export { sparse, type SparseBlock } from './user/sparse.ts';
export { blockCells, isBlock, putBlock, type BlockOptions, type BlockRef } from './user/blocks.ts';
export { shrunk, smaller, type Shown, type Smaller } from './user/zoom.ts';
export * from './user/modes.ts';
export {
  records,
  type Latest,
  type LatestSince,
  type Records,
  type Seen,
  type Value,
} from './user/records.ts';
export { diffOf, isDiff, withDiff, type Diff, type DiffParts, type Path } from './kernel/diff.ts';
export {
  diffRecords,
  withDiffs,
  type DiffOptions,
  type DiffRecords,
  type Unmade,
  type Without,
} from './user/diff-records.ts';
export { changedLeaves, frame, stacked, type Frames } from './user/frames.ts';
export * from './user/series.ts';
export {
  nearest,
  within,
  type Hit,
  type Metric,
  type Quick,
  type VectorQuery,
} from './user/vectors.ts';
export * from './user/embeddings.ts';
export {
  enginePieces,
  fileBytes,
  filesIn,
  isFile,
  MissingPiece,
  putFile,
  readFile,
  sendFile,
  withoutFileKeys,
  type FileRef,
  type Pieces,
  type Source,
} from './user/files.ts';
export {
  csvOf,
  exported,
  flatFrontier,
  type ExportQuery,
  type Flat,
  type FlatType,
  type Frontier,
} from './user/frontier.ts';
export * from './user/tools.ts';
export * from './user/parquet.ts';
export * from './user/postgres.ts';
export {
  LogGraph,
  memoryGraph,
  type Followed,
  type Graph,
  type GraphLink,
  type GraphNode,
  type Direction,
  type GraphQuery,
} from './user/graph.ts';
export * from './user/typedb.ts';
export { writtenBy } from './user/why.ts';
export {
  COUNTED,
  levelOf,
  levels,
  readAs,
  SETS,
  trusting,
  type Derivation,
  type Derived,
  type DerivedRow,
  type Reading,
  type Origin,
} from './user/provenance.ts';
