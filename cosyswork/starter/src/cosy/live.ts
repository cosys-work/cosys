/** Answers that keep themselves up to date, for a screen to draw from. */
import type { Device } from './rows.ts';

/**
 * Calls `show` with what `read` gives now, and again whenever that changes: after a row is written or
 * arrives here, or in another process on this device. Returns the way to stop.
 */
export function live<T>(device: Device, read: () => T, show: (value: T) => void, everyMs = 500): () => void {
  let shown: string | undefined;
  let queued = false;
  let stopped = false;
  const look = () => {
    queued = false;
    if (stopped) return;
    const value = read();
    const text = JSON.stringify(value);
    if (text === shown) return;
    shown = text;
    show(value);
  };
  // Many rows can land at once, so look once after them all.
  const soon = () => {
    if (queued) return;
    queued = true;
    setImmediate(look);
  };
  look();
  const unwatch = device.store.watch(soon);
  let version = device.store.version();
  const timer = setInterval(() => {
    const now = device.store.version();
    if (now !== version) soon();
    version = now;
  }, everyMs);
  return () => {
    stopped = true;
    unwatch();
    clearInterval(timer);
  };
}
