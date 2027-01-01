/**
 * **The mailbox's receipt stamp, from a device's side** (TApp's ADR-37 §15 as amended 2027-01-01, call
 * B20). The mailbox service signs a frame's digest with its stamping key and its clock
 * (`@cosys/mailbox`'s `stamp.ts`); the depositor asks for the stamp before it deposits the frame and
 * keeps it beside the frame, and the receiver checks it against the key the service's directory record
 * names. Every row in the frame existed by the stamp's time, whatever the writer's clock said.
 *
 * @module
 */
/** What a stamp's signature covers, before the digest and the time: the service's own. */
export declare const MAILBOX_STAMP_CONTEXT = "cosys/mailbox-stamp/v1";
/** One stamp: the frame's digest, the service's time, its key and its signature, all lowercase hex. */
export interface MailboxStamp {
    readonly digest: string;
    readonly at: string;
    readonly key: string;
    readonly signature: string;
}
/** SHA-256 of a sealed frame, lowercase hex: what a stamp names. */
export declare function frameDigest(blob: Uint8Array): string;
/** The bytes a stamp's signature covers. */
export declare function mailboxStampMessage(digest: string, at: string): Uint8Array;
/**
 * The time a frame existed by, in milliseconds, when `stamp` is the service's stamp over this frame's
 * digest under one of `keys`, the stamping keys the service's directory record names; null otherwise.
 */
export declare function mailboxStampTime(stamp: unknown, blob: Uint8Array, keys: readonly string[]): number | null;
/** How long a service that answered "no stamps here" is left unasked: an hour. */
export declare const STAMP_REFUSAL_REMEMBERED_MS: number;
/**
 * What `createCouchMailbox`'s `stamp` option calls: `POST <server>/stamp` for one digest. A refusal
 * or a failure answers null, and the frame goes without a stamp.
 *
 * Until its stamping seed is set a service answers 404, and every deposit would ask again. After a
 * 404 this answers null without a request for `rememberMs` (an hour by default), then asks once
 * more, so a service that gains a key is picked up within the hour. Each service is remembered apart.
 * Any other refusal, or a failure, is asked again next time. `now` and `refusals` are for a test.
 */
export declare function createMailboxStamps(options: {
    readonly server: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly rememberMs?: number;
    readonly now?: () => number;
    readonly refusals?: Map<string, number>;
}): (digest: string) => Promise<MailboxStamp | null>;
