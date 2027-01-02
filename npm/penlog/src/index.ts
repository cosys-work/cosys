/**
 * PenLog, an append-only database. The kernel keeps MACER records in tiles that never
 * change; user space reads them with SQL and the other modes. See the README for a worked example.
 *
 * @module
 */

export * from './kernel/engine';
export * from './kernel/disk';
export * from './kernel/tile';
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
} from './kernel/remote';
export { Backup, BACKUP_DAYS, type BackedUp, type Restored } from './kernel/backup';
export { Mailbox, memoryKeeper, type Keeper, type Reached, type Synced } from './kernel/mailbox';
export type { Clue } from './kernel/filter';
export { PenLog, type OpensPenLog, type PlainOptions } from './kernel/open';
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
} from './kernel/log';
export type { Noted, NoteKind, Notes } from './kernel/notes';
export * from './kernel/members';
export * from './kernel/order';
export * from './kernel/large-sets';
export {
  covers,
  interestOf,
  interestOrder,
  joined,
  type Interest,
  type Lack,
  type Takes,
} from './kernel/interest';
export { WHOLE_OF, WHOLE_VERSION } from './kernel/wholes';
export * from './kernel/vault';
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
} from './kernel/sealed';
export * from './kernel/seals';
export { devicesOf, type Device } from './kernel/ring';
export * from './kernel/stolen';
export * from './kernel/kinds';
export type { Merged } from './kernel/archetypes';
export { parseWords, type Found as FoundInWords, type Words } from './kernel/words';
export { signerOf, type NativeCheck, type Signer } from './kernel/signed';
export * from './user/plan';
export {
  ANSWERS,
  ERASED,
  ERASURE_RECEIPT,
  ErasureReceipt,
  receiptOf,
  REMAINS,
  type Receipt,
} from './user/receipts';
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
} from './user/table';
export { edited, type Edit } from './user/edit';
export { withViews, type Each } from './user/views';
export { VersionedTables, type RowRunner, type VersionedTable } from './user/versioned';
export {
  tablesOf,
  versionedReads,
  type Offer,
  type Offered,
  type VersionedReads,
} from './user/reads';
export { Following, streamed, type Came, type Newly } from './user/follow';
export * from './user/sql';
export type { Among, AsHeld, Current, Settled } from './user/answer';
export { holds, type Json } from './user/json';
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
} from './user/arrays';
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
} from './user/paths';
export { sparse, type SparseBlock } from './user/sparse';
export { blockCells, isBlock, putBlock, type BlockOptions, type BlockRef } from './user/blocks';
export { shrunk, smaller, type Shown, type Smaller } from './user/zoom';
export * from './user/modes';
export {
  records,
  type Latest,
  type LatestSince,
  type Records,
  type Seen,
  type Value,
} from './user/records';
export { diffOf, isDiff, withDiff, type Diff, type DiffParts, type Path } from './kernel/diff';
export {
  diffRecords,
  withDiffs,
  type DiffOptions,
  type DiffRecords,
  type Unmade,
  type Without,
} from './user/diff-records';
export { changedLeaves, frame, stacked, type Frames } from './user/frames';
export * from './user/series';
export {
  nearest,
  within,
  type Hit,
  type Metric,
  type Quick,
  type VectorQuery,
} from './user/vectors';
export * from './user/embeddings';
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
} from './user/files';
export {
  csvOf,
  exported,
  flatFrontier,
  type ExportQuery,
  type Flat,
  type FlatType,
  type Frontier,
} from './user/frontier';
export * from './user/tools';
export * from './user/parquet';
export * from './user/postgres';
export {
  LogGraph,
  memoryGraph,
  type Followed,
  type Graph,
  type GraphLink,
  type GraphNode,
  type Direction,
  type GraphQuery,
} from './user/graph';
export * from './user/typedb';
export { writtenBy } from './user/why';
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
} from './user/provenance';
