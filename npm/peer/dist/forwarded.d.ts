import type { SyncEntry } from './messages.js';
/**
 * The import a forwarded row is, if it is one: its bridge key and its body's shape. Read without
 * verifying, so a caller that acts on it verifies first (`lab-forward.ts`) or only narrows by it
 * (`withinScope`, which reads the shape to learn the kind a patient's scope may name it by). Its
 * own module so `revocation.ts` reads it without importing the forwarding route.
 */
export declare function readImport(row: SyncEntry): {
    readonly bridge: string;
    readonly as: string;
} | null;
