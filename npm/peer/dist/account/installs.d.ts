export type InstallKind = 'join' | 'retire';
export interface InstallRow {
    /** A ULID, made where the row was signed. */
    readonly id: string;
    readonly kind: InstallKind;
    /** The install's device id (ADR-02 §3), which every row it writes carries. */
    readonly deviceId: string;
    /** The install's own Ed25519 key, lowercase hex: what it seals and signs with. */
    readonly installKey: string;
    readonly at: string;
    /** The account key the row is signed with, lowercase hex. */
    readonly accountKey: string;
    readonly signature: string;
}
export interface Install {
    readonly deviceId: string;
    readonly installKey: string;
    readonly joinedAt: string;
    readonly retiredAt: string | null;
}
/** A join or a retire, signed with the account's seed. */
export declare function signInstallRow(accountSeed: Uint8Array, fields: {
    readonly id: string;
    readonly kind: InstallKind;
    readonly deviceId: string;
    readonly installKey: string;
    readonly at: string;
}): InstallRow;
/** Whether a row is this account's, signed with its key, and well formed. Never throws. */
export declare function verifyInstallRow(row: InstallRow, accountKey: string): boolean;
/** The account's installs: every one that joined, and when it was retired, if it was. */
export declare function foldInstalls(rows: readonly InstallRow[], accountKey: string): readonly Install[];
/** Whether `installKey` acts for the account now: joined, and not retired. */
export declare function actsForAccount(rows: readonly InstallRow[], accountKey: string, installKey: string): boolean;
