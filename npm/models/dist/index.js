/**
 * Models that run on a person's own device: what to download, how large it is, the digest it must match,
 * and the rules of the download. It names no host, opens no connection and runs no model.
 *
 * @module
 */
export { LICENCE, MODELS } from './catalogue.js';
export { deviceGate, STORAGE_FACTOR } from './device.js';
export { downloadModel, downloadRefusal, installedBytes, isInstalled, pruneUnlisted, stagedBytes, } from './download.js';
export { hostOf, hostsOf, isPinned, modelBytes, runBytes, } from './model.js';
