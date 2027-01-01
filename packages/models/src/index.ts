/**
 * Models that run on a person's own device: what to download, how large it is, the digest it must match,
 * and the rules of the download. It names no host, opens no connection and runs no model.
 *
 * @module
 */

export { type CatalogueModel, LICENCE, MODELS } from './catalogue.ts';
export { type DeviceCapacity, type DeviceGate, deviceGate, type DeviceReason, STORAGE_FACTOR } from './device.ts';
export {
  type DownloadDeps,
  type DownloadEvent,
  downloadModel,
  type DownloadOptions,
  type DownloadOutcome,
  type DownloadProgress,
  type DownloadRefusal,
  downloadRefusal,
  type DownloadRules,
  installedBytes,
  isInstalled,
  pruneUnlisted,
  stagedBytes,
} from './download.ts';
export {
  type FileRole,
  type FileSource,
  hostOf,
  hostsOf,
  isPinned,
  type Model,
  modelBytes,
  type ModelFile,
  type ModelInput,
  runBytes,
  type ServedFile,
} from './model.ts';
export type {
  ConnectionKind,
  Fetcher,
  FetchProgress,
  FetchRequest,
  ModelStore,
  NetworkProbe,
} from './ports.ts';
