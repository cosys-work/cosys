/**
 * PenLog, an append-only database. The kernel keeps MACER records in tiles that never
 * change; user space reads them with SQL and the other modes. See the README for a worked example.
 *
 * @module
 */

export * from './kernel/engine';
export * from './kernel/disk';
export * from './kernel/tile';
export * from './kernel/remote';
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
export * from './kernel/kinds';
export { signerOf, type NativeCheck, type Signer } from './kernel/signed';
export * from './user/plan';
export {
  cutOf,
  existing,
  lostIn,
  only,
  shown,
  type Cell,
  type Column,
  type Table,
} from './user/table';
export { edited, type Edit } from './user/edit';
export { Following, type Came } from './user/follow';
export * from './user/sql';
export type { Among, AsHeld, Current, Settled } from './user/answer';
export { holds, type Json } from './user/json';
export * from './user/arrays';
export * from './user/modes';
export { records, type Latest, type Records, type Seen } from './user/records';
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
export * from './user/files';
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
