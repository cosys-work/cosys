/**
 * What a backend owes, as seeded laws. A backend passes when `storeLaws` returns: its two verbs then
 * behave as a pen log's do, and every answer PrismQL gives over it is the one it gives in memory.
 *
 * @module
 */
import { type Store } from './store.js';
/** The seed of `storeLaws` and how many runs it makes. */
export interface StoreLawOptions {
    readonly seed?: number;
    readonly runs?: number;
}
/**
 * Runs the laws on fresh stores from `open`:
 *
 * 1. a scan gives exactly the records a scan of the same set in memory gives, each as appended;
 * 2. appending again, in any order, any batches and any key order, changes nothing;
 * 3. a scan only grows as records are appended;
 * 4. a different record under a held id is refused with a `PenError` and the held one stays;
 * 5. appends made at once all arrive.
 */
export declare function storeLaws(open: () => Promise<Store>, options?: StoreLawOptions): Promise<void>;
