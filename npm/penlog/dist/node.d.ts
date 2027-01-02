/**
 * A log in a folder, opened in one line. It needs Node 22.13 or later, for the SQLite that comes with it, and no package.
 *
 * @module
 */
import { type Kind } from './kernel/kinds.js';
import type { Keeper } from './kernel/mailbox.js';
import type { SealedLog, SealedLogOptions } from './kernel/sealed.js';
/**
 * What `openFolder` needs. Only `key` and `kinds` are required. Without a `signer` nothing can be written,
 * and without a `door` as well nothing is taken from others.
 */
export interface FolderOptions extends Partial<Pick<SealedLogOptions, 'signer' | 'door' | 'interest' | 'member' | 'nativeCheck' | 'memory' | 'stolen'>> {
    /** 32 bytes from the system's keystore. Without them nothing in the folder can be read again. */
    readonly key: Uint8Array;
    /** Every kind that this log takes. A record of another is kept closed. */
    readonly kinds: readonly Kind[];
}
/**
 * A folder to back a log up to, such as one on another disk: `log.backUp(new Backup(folderKeeper(path), key), Date.now())`.
 * Each thing is a file. One is only ever there whole, also when the power goes.
 */
export declare function folderKeeper(folder: string): Keeper;
/** A log that is open. Close it when the program is done with it. */
export type FolderLog = SealedLog & {
    readonly close: () => void;
};
/**
 * Opens the log in this folder, and makes both when they are not there. All of it is encrypted: the log in `pen.db`, and
 * the key of each record in `vault.db`, which has to be left out of backups that keep old versions. Without a `door`
 * it takes records of its own `signer` and nobody else's.
 */
export declare function openFolder(folder: string, o: FolderOptions): Promise<FolderLog>;
