/**
 * What a model is here: files with sizes and digests, and the upstream commit they were read at.
 *
 * @module
 */
const DIGEST = /^[0-9a-f]{64}$/;
const HOST = /^https:\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\//;
/**
 * The host of an address, or `null` when it is not one a download may use. It is strict on purpose:
 * `https://` and a plain lowercase host, with no port, no user name and no `@`.
 */
export function hostOf(url) {
    return HOST.exec(url)?.[1] ?? null;
}
/** The hosts a list of models is fetched from, sorted, each once. */
export function hostsOf(models) {
    const hosts = models.flatMap((model) => model.files.map((file) => hostOf(file.url)));
    return [...new Set(hosts.filter((host) => host !== null))].sort();
}
/** Whether every file has a digest, a size and an address a download may use. */
export function isPinned(model) {
    return (model.files.length > 0 &&
        model.files.every((file) => DIGEST.test(file.sha256) && file.bytes > 0 && hostOf(file.url) !== null));
}
/** The size of every file of a model together: what a person is told before they agree to a download. */
export function modelBytes(model) {
    return model.files.reduce((total, file) => total + file.bytes, 0);
}
/** What it takes to run a model: its own files, and those of the model it extends. */
export function runBytes(model, models) {
    const base = model.extends === undefined ? undefined : models.find(({ id }) => id === model.extends);
    return modelBytes(model) + (base === undefined ? 0 : modelBytes(base));
}
