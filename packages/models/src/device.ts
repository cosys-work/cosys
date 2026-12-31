/**
 * Whether a device can hold and run a model.
 *
 * @module
 */

/** What was measured on the device. */
export interface DeviceCapacity {
  /** The memory the operating system says exists, which is less than the figure on the box. */
  readonly totalRamBytes: number;
  readonly freeStorageBytes: number;
}

/** Why a device does not qualify. `unknown` is a measurement that gave no answer. */
export type DeviceReason = 'ram' | 'storage' | 'unknown';

/** Whether a device qualifies. */
export type DeviceGate =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: DeviceReason };

/** Free storage a download asks for, as a multiple of the model's size. */
export const STORAGE_FACTOR = 2;

/**
 * Whether a device has the memory an app asks for and room for the model twice over. A figure that
 * could not be read counts as no, since a model that does not fit in memory gets the app closed by the
 * operating system.
 */
export function deviceGate(capacity: DeviceCapacity, modelBytes: number, minRamBytes: number): DeviceGate {
  const { totalRamBytes, freeStorageBytes } = capacity;
  if (!Number.isFinite(totalRamBytes) || totalRamBytes <= 0) return { allowed: false, reason: 'unknown' };
  if (!Number.isFinite(freeStorageBytes) || freeStorageBytes < 0) return { allowed: false, reason: 'unknown' };
  if (totalRamBytes < minRamBytes) return { allowed: false, reason: 'ram' };
  if (freeStorageBytes < modelBytes * STORAGE_FACTOR) return { allowed: false, reason: 'storage' };
  return { allowed: true };
}
