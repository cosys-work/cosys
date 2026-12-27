/**
 * A bridge's state kept as one JSON file on its own volume, opened with {@link openFileState}.
 * @module
 */
import { type BridgeState } from '../state.js';
/**
 * A bridge's state on its own volume (ADR-22 §2): one JSON file, rewritten whole after every
 * change, through a temporary file and a rename so a crash mid-write leaves the last good copy.
 *
 * One file is enough for what a bridge holds: which origins it wrote, who is paired, what waits
 * and what it offered. It is bookkeeping about patients and nothing of their record but the
 * deferred items, which wait at most thirty days (`loop.ts`). The volume is the operator's to
 * encrypt and back up, within the backup window its directory entry states.
 */
export declare function openFileState(path: string): Promise<BridgeState>;
