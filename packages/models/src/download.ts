/**
 * Downloading a model, and every rule it keeps: the device, the pins, the hosts, Wi-Fi, carrying on
 * where an attempt stopped, and the digest.
 *
 * @module
 */

import { createSha256Stream } from '@cosys/crypto';

import { type DeviceCapacity, deviceGate } from './device.ts';
import { hostOf, isPinned, type Model, modelBytes, type ModelFile, type ServedFile } from './model.ts';
import type { ConnectionKind, Fetcher, ModelStore, NetworkProbe } from './ports.ts';

/**
 * Why a download will not start: the device has too little memory or its figures could not be read, there
 * is too little room, a file has no digest or an address outside `hosts`, the connection is not Wi-Fi, or
 * there is no connection that could be identified.
 */
export type DownloadRefusal = 'device' | 'storage' | 'unpinned' | 'metered' | 'offline';

/** How a download ended. After `transport` and `cancelled` the part that arrived is kept. */
export type DownloadOutcome =
  | { readonly ok: true; readonly bytes: number }
  | { readonly ok: false; readonly refusal: DownloadRefusal }
  | { readonly ok: false; readonly failure: 'digest' | 'transport' | 'cancelled' };

/** How far a whole model has come. */
export interface DownloadProgress {
  /** Which file, counted from one. */
  readonly fileIndex: number;
  readonly fileCount: number;
  /** Over the whole model, not this file. */
  readonly bytesWritten: number;
  readonly totalBytes: number;
  /** Present while a file that has arrived is checked against its digest, which takes a while. */
  readonly phase?: 'verify';
}

/** What happened, for an app's own log. No event carries an address, a path or an error's message. */
export type DownloadEvent =
  | { readonly type: 'refused'; readonly modelId: string; readonly refusal: DownloadRefusal }
  | { readonly type: 'begin'; readonly modelId: string; readonly files: number; readonly bytes: number; readonly connection: ConnectionKind }
  | { readonly type: 'verified'; readonly modelId: string; readonly name: string; readonly bytes: number; readonly ms: number; readonly native: boolean }
  | { readonly type: 'mismatch'; readonly modelId: string; readonly name: string }
  | {
      readonly type: 'failed';
      readonly modelId: string;
      readonly name: string;
      readonly stage: 'transport' | 'digest' | 'commit';
      /** What was thrown. Its message may hold a path, so an app says less than all of it. */
      readonly error: unknown;
      /** Bytes in staging, or `-1` when they could not be read. */
      readonly stagedBytes: number;
    }
  | { readonly type: 'done'; readonly modelId: string; readonly bytes: number; readonly ms: number };

/** The rules an app sets. */
export interface DownloadRules {
  /** The hosts a file may come from. */
  readonly hosts: readonly string[];
  /** The memory a device needs, as the operating system counts it. */
  readonly minRamBytes: number;
  /** The person chose to use mobile data for this download. Wi-Fi only without it. */
  readonly allowMetered?: boolean;
}

/** What a download runs on. */
export interface DownloadDeps {
  readonly store: ModelStore;
  readonly fetcher: Fetcher;
  readonly probe: NetworkProbe;
  readonly capacity: DeviceCapacity;
  /** SHA-256 of the file at a path, in native code. Without it the digest is worked out in JavaScript. */
  readonly hashFile?: (path: string) => Promise<string>;
}

/** How a download is watched and stopped. */
export interface DownloadOptions extends DownloadRules {
  readonly onProgress?: (progress: DownloadProgress) => void;
  readonly onEvent?: (event: DownloadEvent) => void;
  readonly signal?: AbortSignal;
}

/**
 * Whether a download may start, without starting it. A screen asks this before it draws a button.
 * A connection nobody could identify is refused, and `allowMetered` does not change that.
 */
export function downloadRefusal(
  model: Model<ServedFile>,
  capacity: DeviceCapacity,
  connection: ConnectionKind,
  rules: DownloadRules,
): DownloadRefusal | null {
  if (!isPinned(model)) return 'unpinned';
  if (!model.files.every((file) => rules.hosts.includes(hostOf(file.url) ?? ''))) return 'unpinned';
  const gate = deviceGate(capacity, modelBytes(model), rules.minRamBytes);
  if (!gate.allowed) return gate.reason === 'storage' ? 'storage' : 'device';
  if (connection === 'none' || connection === 'unknown') return 'offline';
  if (connection === 'metered' && rules.allowMetered !== true) return 'metered';
  return null;
}

/**
 * Downloads every file of a model, checks each against its digest and puts it in place, one file at a
 * time. A file already in place is not fetched again, and one that stopped part way carries on. A file
 * whose digest does not match is thrown away and not tried again.
 */
export async function downloadModel(
  model: Model<ServedFile>,
  deps: DownloadDeps,
  options: DownloadOptions,
): Promise<DownloadOutcome> {
  const { store, fetcher, probe, capacity, hashFile } = deps;
  const say = (event: DownloadEvent) => options.onEvent?.(event);
  const modelId = model.id;
  const connection = await probe.connection();
  const refusal = downloadRefusal(model, capacity, connection, options);
  if (refusal !== null) {
    say({ type: 'refused', modelId, refusal });
    return { ok: false, refusal };
  }

  const totalBytes = modelBytes(model);
  const fileCount = model.files.length;
  const startedAt = Date.now();
  let committed = 0;
  say({ type: 'begin', modelId, files: fileCount, bytes: totalBytes, connection });

  for (const [index, file] of model.files.entries()) {
    const { name } = file;
    const at = (bytesWritten: number, phase?: 'verify') =>
      options.onProgress?.({
        fileIndex: index + 1,
        fileCount,
        bytesWritten,
        totalBytes,
        ...(phase === undefined ? {} : { phase }),
      });
    const failed = async (stage: 'transport' | 'digest' | 'commit', error: unknown) =>
      say({
        type: 'failed',
        modelId,
        name,
        stage,
        error,
        stagedBytes: await store.stagedSize(modelId, name).catch(() => -1),
      });

    if (await isInPlace(store, modelId, file)) {
      committed += file.bytes;
      at(committed);
      continue;
    }

    // A staged file longer than the right one is not the start of it, so it goes. One of exactly the
    // right size stopped between its last byte and its check, and goes straight to the check.
    const staged = await store.stagedSize(modelId, name).catch(() => 0);
    if (staged > file.bytes) await store.discardStaged(modelId, name).catch(() => undefined);
    const resumeFrom = staged > 0 && staged <= file.bytes ? staged : 0;

    const before = committed;
    if (resumeFrom < file.bytes) {
      try {
        await fetcher.download({
          url: file.url,
          destinationUri: store.stagingUriFor(modelId, name),
          resumeFrom,
          signal: options.signal,
          onProgress: ({ bytesWritten }) => at(before + bytesWritten),
        });
      } catch (error) {
        const cancelled = options.signal?.aborted === true;
        await failed('transport', error);
        return { ok: false, failure: cancelled ? 'cancelled' : 'transport' };
      }
    }

    at(before + file.bytes, 'verify');
    let digest: string;
    try {
      const verifying = Date.now();
      digest =
        hashFile === undefined
          ? await digestOf(store.readStaged(modelId, name))
          : await hashFile(store.stagingPathFor(modelId, name));
      say({ type: 'verified', modelId, name, bytes: file.bytes, ms: Date.now() - verifying, native: hashFile !== undefined });
    } catch (error) {
      // The file could not be read, which says nothing against its bytes, so it is kept.
      await failed('digest', error);
      return { ok: false, failure: 'transport' };
    }
    if (digest !== file.sha256) {
      await store.discardStaged(modelId, name).catch(() => undefined);
      say({ type: 'mismatch', modelId, name });
      return { ok: false, failure: 'digest' };
    }

    try {
      committed += await store.commit(modelId, name);
    } catch (error) {
      await failed('commit', error);
      return { ok: false, failure: 'transport' };
    }
    at(committed);
  }

  say({ type: 'done', modelId, bytes: committed, ms: Date.now() - startedAt });
  return { ok: true, bytes: committed };
}

/** The digest was checked when the file was put in place, so its size is what is read from then on. */
async function isInPlace(store: ModelStore, modelId: string, file: ModelFile): Promise<boolean> {
  return (await store.sizeOf(modelId, file.name)) === file.bytes;
}

/** Whether every file of a model is in place at its full size. */
export async function isInstalled(store: ModelStore, model: Model): Promise<boolean> {
  for (const file of model.files) if (!(await isInPlace(store, model.id, file))) return false;
  return true;
}

/** Bytes of a model's files in place, complete or not. */
export async function installedBytes(store: ModelStore, model: Model): Promise<number> {
  let bytes = 0;
  for (const file of model.files) bytes += await store.sizeOf(model.id, file.name);
  return bytes;
}

/** Bytes in staging that the next attempt will not fetch again. They are not checked yet. */
export async function stagedBytes(store: ModelStore, model: Model): Promise<number> {
  let bytes = 0;
  for (const file of model.files) {
    if (await isInPlace(store, model.id, file)) continue;
    bytes += Math.min(await store.stagedSize(model.id, file.name), file.bytes);
  }
  return bytes;
}

/**
 * Removes every model that is not in `models`, and gives their ids. An app calls it when it starts, so a
 * model its last version used does not keep gigabytes that no screen shows.
 */
export async function pruneUnlisted(store: ModelStore, models: readonly Model[]): Promise<readonly string[]> {
  const listed = new Set(models.map(({ id }) => id));
  const gone = (await store.listModels()).filter((id) => !listed.has(id));
  for (const id of gone) await store.removeModel(id);
  return gone;
}

async function digestOf(chunks: AsyncIterable<Uint8Array>): Promise<string> {
  const stream = createSha256Stream();
  for await (const chunk of chunks) stream.update(chunk);
  return stream.hex();
}
