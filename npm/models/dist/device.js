/**
 * Whether a device can hold and run a model.
 *
 * @module
 */
/** Free storage a download asks for, as a multiple of the model's size. */
export const STORAGE_FACTOR = 2;
/**
 * Whether a device has the memory an app asks for and room for the model twice over. A figure that
 * could not be read counts as no, since a model that does not fit in memory gets the app closed by the
 * operating system.
 */
export function deviceGate(capacity, modelBytes, minRamBytes) {
    const { totalRamBytes, freeStorageBytes } = capacity;
    if (!Number.isFinite(totalRamBytes) || totalRamBytes <= 0)
        return { allowed: false, reason: 'unknown' };
    if (!Number.isFinite(freeStorageBytes) || freeStorageBytes < 0)
        return { allowed: false, reason: 'unknown' };
    if (totalRamBytes < minRamBytes)
        return { allowed: false, reason: 'ram' };
    if (freeStorageBytes < modelBytes * STORAGE_FACTOR)
        return { allowed: false, reason: 'storage' };
    return { allowed: true };
}
