/**
 * What an app supplies: the network and the folder the models live in. Nothing in this package opens a
 * connection or touches a disk.
 *
 * @module
 */
/** How far one file has come. */
export interface FetchProgress {
    /** Bytes in the file, those of an earlier attempt included. */
    readonly bytesWritten: number;
    /** What the server said it would send, or `-1` when it did not say. */
    readonly totalBytes: number;
}
/** One file to fetch. */
export interface FetchRequest {
    readonly url: string;
    /** The staged file to write to. */
    readonly destinationUri: string;
    /**
     * Bytes already there from an earlier attempt, to carry on from. A fetcher or a server that cannot
     * resume writes the whole file again, which is slower and still right.
     */
    readonly resumeFrom?: number;
    readonly onProgress?: (progress: FetchProgress) => void;
    readonly signal?: AbortSignal;
}
/** Moves bytes from an address to a file, and does nothing else. */
export interface Fetcher {
    /** Resolves when the bytes are on disk. Rejects on any failure, and when it is aborted. */
    download(request: FetchRequest): Promise<void>;
}
/** What the connection is, as far as the Wi-Fi rule goes. */
export type ConnectionKind = 'wifi' | 'metered' | 'none' | 'unknown';
/** Says what the device is connected to. */
export interface NetworkProbe {
    connection(): Promise<ConnectionKind>;
}
/**
 * Where models live. Nothing is downloaded straight into place: a file arrives in staging, is hashed,
 * and is committed only when its digest matches, so a file in place is a file that was checked.
 */
export interface ModelStore {
    /** Ids of the models that have a folder, complete or not. */
    listModels(): Promise<string[]>;
    /** Bytes of a committed file, or zero. */
    sizeOf(modelId: string, name: string): Promise<number>;
    /** The address a fetcher writes a staged file to. */
    stagingUriFor(modelId: string, name: string): string;
    /** The same staged file as a filesystem path, for a digest worked out by native code. */
    stagingPathFor(modelId: string, name: string): string;
    /** Bytes of a staged file, or zero. */
    stagedSize(modelId: string, name: string): Promise<number>;
    /** A staged file in pieces. These files are gigabytes, so it is never read whole. */
    readStaged(modelId: string, name: string): AsyncIterable<Uint8Array>;
    /** Moves a checked file out of staging and gives its size. */
    commit(modelId: string, name: string): Promise<number>;
    /** Throws a staged file away. */
    discardStaged(modelId: string, name: string): Promise<void>;
    /** Removes a model with anything it has in staging. */
    removeModel(modelId: string): Promise<void>;
}
