/**
 * What a model is here: files with sizes and digests, and the upstream commit they were read at.
 *
 * @module
 */
/** What a model reads, besides being asked in text. */
export type ModelInput = 'text' | 'image' | 'sound';
/** A file's job in the model: the weights, or the projector that lets them read images and sound. */
export type FileRole = 'model' | 'mmproj';
/**
 * Where a file was published, without the host: a repository on a model registry, the commit, and the
 * path in it. An app joins these to the host it chose, so no host is named in this package.
 */
export interface FileSource {
    readonly repository: string;
    /** A commit, never a branch: a file published again upstream changes nothing here. */
    readonly revision: string;
    readonly path: string;
}
/** One file of a model. */
export interface ModelFile {
    readonly role: FileRole;
    /** The name it is stored under, inside the model's own folder. */
    readonly name: string;
    readonly bytes: number;
    /** SHA-256 of the whole file in lowercase hex. A file that does not match is deleted, not run. */
    readonly sha256: string;
}
/** A model a device can download and run. */
export interface Model<F extends ModelFile = ModelFile> {
    readonly id: string;
    /** The model's published name, for a person to read. */
    readonly label: string;
    readonly files: readonly F[];
    /** The id of the model this one adds to, whose files it needs as well. */
    readonly extends?: string;
}
/** A file with the address this app fetches it from. */
export interface ServedFile extends ModelFile {
    readonly url: string;
}
/**
 * The host of an address, or `null` when it is not one a download may use. It is strict on purpose:
 * `https://` and a plain lowercase host, with no port, no user name and no `@`.
 */
export declare function hostOf(url: string): string | null;
/** The hosts a list of models is fetched from, sorted, each once. */
export declare function hostsOf(models: readonly Model<ServedFile>[]): readonly string[];
/** Whether every file has a digest, a size and an address a download may use. */
export declare function isPinned(model: Model<ServedFile>): boolean;
/** The size of every file of a model together: what a person is told before they agree to a download. */
export declare function modelBytes(model: Model): number;
/** What it takes to run a model: its own files, and those of the model it extends. */
export declare function runBytes(model: Model, models: readonly Model[]): number;
