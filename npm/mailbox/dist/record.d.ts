/**
 * The record a person publishes about themselves, and the check that they signed it.
 *
 * The service acts on a record: its `deposits` say who may write to its owner, and its `groups` who may
 * share a mailbox. So a record is verified before it is stored, and again before it allows anything.
 * The bytes are `recordBytes` in `@cosys/peer`'s `directory.ts`, exactly: a change there is one here.
 *
 * @module
 */
/** A code offered to somebody the owner has not met: its digest, and when it ends. */
export interface Offer {
    readonly digest: string;
    readonly until: string;
    /** Good once for each person, and not once in all. */
    readonly reusable?: boolean;
}
/** What a person says about themselves, for others to reach them by. */
export interface DirectoryRecord {
    /** Their identity key, in hex. */
    readonly identity: string;
    /** `mbx-<identity>`. */
    readonly mailbox: string;
    readonly mailboxKey: string;
    readonly mailboxCertificate: string;
    readonly endpoint: unknown;
    /** Who may write to them: an entry for each, which says nobody's key (`depositorEntry`). */
    readonly deposits: readonly string[];
    /** Mailboxes several people share, by group id, with an entry for each person in it. */
    readonly groups?: Readonly<Record<string, readonly string[]>>;
    /** One-time codes that open one group. */
    readonly intake?: {
        readonly group: string;
        readonly offers: readonly Offer[];
    };
    readonly operators?: readonly string[];
    readonly onTopics?: boolean;
    /** The rotation by which they moved to another key. Kept as it was signed, and not judged here. */
    readonly movedTo?: {
        readonly id: string;
        readonly from: string;
        readonly to: string;
        readonly at: string;
        readonly fromSignature: string;
        readonly toSignature: string;
    };
    readonly nostr?: string;
    readonly nostrProof?: string;
    readonly updatedAt: string;
}
/** A record with its owner's signature, and what the host keeps beside it. */
export interface SignedRecord {
    readonly record: DirectoryRecord;
    readonly signature: string;
    readonly entries?: readonly unknown[];
}
/** The bytes a record's owner signs. */
export declare function directoryRecordBytes(record: DirectoryRecord): Uint8Array;
/** Whether `{ record, signature }` was signed by the identity it describes. Never throws. */
export declare function verifySignedRecord(signed: unknown): signed is SignedRecord;
