/**
 * Downloading a model, and every rule it keeps: the device, the pins, the hosts, Wi-Fi, carrying on
 * where an attempt stopped, and the digest.
 *
 * @module
 */
import { type DeviceCapacity } from './device.js';
import { type Model, type ServedFile } from './model.js';
import type { ConnectionKind, Fetcher, ModelStore, NetworkProbe } from './ports.js';
/**
 * Why a download will not start: the device has too little memory or its figures could not be read, there
 * is too little room, a file has no digest or an address outside `hosts`, the connection is not Wi-Fi, or
 * there is no connection that could be identified.
 */
export type DownloadRefusal = 'device' | 'storage' | 'unpinned' | 'metered' | 'offline';
/** How a download ended. After `transport` and `cancelled` the part that arrived is kept. */
export type DownloadOutcome = {
    readonly ok: true;
    readonly bytes: number;
} | {
    readonly ok: false;
    readonly refusal: DownloadRefusal;
} | {
    readonly ok: false;
    readonly failure: 'digest' | 'transport' | 'cancelled';
};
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
export type DownloadEvent = {
    readonly type: 'refused';
    readonly modelId: string;
    readonly refusal: DownloadRefusal;
} | {
    readonly type: 'begin';
    readonly modelId: string;
    readonly files: number;
    readonly bytes: number;
    readonly connection: ConnectionKind;
} | {
    readonly type: 'verified';
    readonly modelId: string;
    readonly name: string;
    readonly bytes: number;
    readonly ms: number;
    readonly native: boolean;
} | {
    readonly type: 'mismatch';
    readonly modelId: string;
    readonly name: string;
} | {
    readonly type: 'failed';
    readonly modelId: string;
    readonly name: string;
    readonly stage: 'transport' | 'digest' | 'commit';
    /** What was thrown. Its message may hold a path, so an app says less than all of it. */
    readonly error: unknown;
    /** Bytes in staging, or `-1` when they could not be read. */
    readonly stagedBytes: number;
} | {
    readonly type: 'done';
    readonly modelId: string;
    readonly bytes: number;
    readonly ms: number;
};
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
export declare function downloadRefusal(model: Model<ServedFile>, capacity: DeviceCapacity, connection: ConnectionKind, rules: DownloadRules): DownloadRefusal | null;
/**
 * Downloads every file of a model, checks each against its digest and puts it in place, one file at a
 * time. A file already in place is not fetched again, and one that stopped part way carries on. A file
 * whose digest does not match is thrown away and not tried again.
 */
export declare function downloadModel(model: Model<ServedFile>, deps: DownloadDeps, options: DownloadOptions): Promise<DownloadOutcome>;
/** Whether every file of a model is in place at its full size. */
export declare function isInstalled(store: ModelStore, model: Model): Promise<boolean>;
/** Bytes of a model's files in place, complete or not. */
export declare function installedBytes(store: ModelStore, model: Model): Promise<number>;
/** Bytes in staging that the next attempt will not fetch again. They are not checked yet. */
export declare function stagedBytes(store: ModelStore, model: Model): Promise<number>;
/**
 * Removes every model that is not in `models`, and gives their ids. An app calls it when it starts, so a
 * model its last version used does not keep gigabytes that no screen shows.
 */
export declare function pruneUnlisted(store: ModelStore, models: readonly Model[]): Promise<readonly string[]>;
