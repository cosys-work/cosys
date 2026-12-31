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

const DIGEST = /^[0-9a-f]{64}$/;
const HOST = /^https:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\//;

/**
 * The host of an address, or `null` when it is not one a download may use. It is strict on purpose:
 * `https://` and a plain lowercase host, with no port, no user name and no `@`.
 */
export function hostOf(url: string): string | null {
  return HOST.exec(url)?.[1] ?? null;
}

/** The hosts a list of models is fetched from, sorted, each once. */
export function hostsOf(models: readonly Model<ServedFile>[]): readonly string[] {
  const hosts = models.flatMap((model) => model.files.map((file) => hostOf(file.url)));
  return [...new Set(hosts.filter((host): host is string => host !== null))].sort();
}

/** Whether every file has a digest, a size and an address a download may use. */
export function isPinned(model: Model<ServedFile>): boolean {
  return (
    model.files.length > 0 &&
    model.files.every((file) => DIGEST.test(file.sha256) && file.bytes > 0 && hostOf(file.url) !== null)
  );
}

/** The size of every file of a model together: what a person is told before they agree to a download. */
export function modelBytes(model: Model): number {
  return model.files.reduce((total, file) => total + file.bytes, 0);
}

/** What it takes to run a model: its own files, and those of the model it extends. */
export function runBytes(model: Model, models: readonly Model[]): number {
  const base = model.extends === undefined ? undefined : models.find(({ id }) => id === model.extends);
  return modelBytes(model) + (base === undefined ? 0 : modelBytes(base));
}
