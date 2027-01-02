/**
 * Where the keys of sealed records are kept: the one place in PenLog that forgets. It is a store of
 * its own, never a table of the log, because the log's file refuses a delete and its tiles travel.
 *
 * @module
 */
import type { SqlRunner } from './engine.js';
/**
 * Where the keys of sealed records are kept. A redaction is as good as its `destroy`, so an implementation
 * must not leave a key where it can be found again.
 */
export interface Vault {
    /** Keeps the keys. Returns once they would survive a power cut. A key already held is left. */
    put(keys: ReadonlyMap<string, Uint8Array>): Promise<void>;
    /** The keys held among these. */
    get(ids: readonly string[]): Promise<Map<string, Uint8Array>>;
    /**
     * Destroys these keys, and what earlier calls may have left of theirs when they were cut short.
     * Safe to repeat. Throws when a trace is known to remain.
     */
    destroy(ids: readonly string[]): Promise<void>;
    /**
     * What the log noted last under this name, so that it need not go through all that was ever redacted when it opens. It
     * belongs in the vault's own store: a vault that is put back as it was then says so, and the log destroys again what came
     * back. Without this and `setNote` opening takes longer, and nothing else changes.
     */
    note?(name: string): Promise<Uint8Array | null>;
    /** Notes this in place of what was noted before. A power cut may take it back, and never the keys destroyed before it. */
    setNote?(name: string, note: Uint8Array): Promise<void>;
}
/**
 * A vault in memory, for tests. When the program ends the keys are gone, and nobody can read those records
 * again unless their keys are held elsewhere.
 */
export declare function memoryVault(): Vault;
/** Run on every connection to the vault's file, not once: `secure_delete` belongs to the connection. */
export declare const vaultSql: () => string[];
/**
 * SQLite, in a file apart from the log and opened with SQLCipher. A destroyed key is overwritten in
 * the file and the write-ahead log is emptied. A disk or a backup may still hold old blocks, which is
 * why the file itself has to be encrypted and left out of backups that keep old versions.
 */
export declare function sqlVault(options: {
    readonly run: SqlRunner;
}): Vault;
/**
 * Any vault, with its keys and their names encrypted under one key, for a store that cannot encrypt its own file. A key
 * that is destroyed is gone from it as from the vault below.
 */
export declare function encryptedVault(options: {
    readonly under: Vault;
    readonly key: Uint8Array;
}): Vault;
