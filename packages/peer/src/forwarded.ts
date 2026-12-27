import type { SyncEntry } from './messages.ts';

/**
 * The import a forwarded row is, if it is one: its bridge key and its body's shape. Read without
 * verifying, so a caller that acts on it verifies first (`lab-forward.ts`) or only narrows by it
 * (`withinScope`, which reads the shape to learn the kind a patient's scope may name it by). Its
 * own module so `revocation.ts` reads it without importing the forwarding route.
 */
export function readImport(
  row: SyncEntry,
): { readonly bridge: string; readonly as: string } | null {
  try {
    const payload = JSON.parse(row.payload) as { bridge?: unknown; body?: { as?: unknown } };
    if (typeof payload.bridge !== 'string' || typeof payload.body?.as !== 'string') return null;
    return { bridge: payload.bridge, as: payload.body.as };
  } catch {
    return null;
  }
}
