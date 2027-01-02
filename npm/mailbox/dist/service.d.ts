/**
 * A mailbox service: who may leave sealed mail for whom, and who may collect it.
 *
 * CouchDB holds the frames and cannot read them. This service holds no frame. It keeps the signed
 * record each person publishes about themselves, checks a signature for every request, and hands out
 * short-lived tokens that open one mailbox in one direction:
 *
 * - `POST /challenge` gives a nonce, and `POST /token` a token for a signature over it.
 * - `GET` and `PUT /directory/<key>` read and store a person's own signed record. Its `deposits` and
 *   `groups` say who may write to them, and nobody else can change them.
 * - `POST /purge` removes frames for the person whose mailbox they are in, which CouchDB lets only a
 *   server administrator do.
 * - `POST /stamp` signs the digests of frames a sender is about to deposit with the service's stamping
 *   key and its clock (`stamp.ts`), and `GET /stamp` gives that key. Without a stamping key, both are
 *   refused.
 *
 * There is no account, password or session. A key that can sign can collect its own mail.
 *
 * @module
 */
import { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type SignedRecord } from './record.js';
import { type Role } from './tokens.js';
/**
 * Frames one depositor may have waiting in one mailbox, whatever their dates: the depositor writes
 * the date, so counting by it would count nothing. Collecting makes room again.
 */
export declare const DEPOSIT_QUOTA = 5000;
/** Unconsumed challenges held at once. A challenge costs nothing to ask for, so the table is bounded. */
export declare const MAX_TRACKED_NONCES = 100000;
/** The largest request body the listener reads. The largest real one is a directory record. */
export declare const MAX_BODY_BYTES: number;
/**
 * Mailboxes made for callers at one address in 24 hours. A key costs nothing and an address does, so
 * this bounds a loop that mints keys. One address can be a clinic's Wi-Fi or a town behind a
 * carrier's NAT, so it is far above what those reach in a day.
 */
export declare const MAILBOXES_PER_ADDRESS_PER_DAY = 200;
/** Addresses the count above holds at once. */
export declare const MAX_TRACKED_ADDRESSES = 100000;
/**
 * How far ahead of the service's clock a record may be dated: what `createDirectoryClient` reads one
 * to. Dated further, it would outrank every record its owner publishes after it.
 */
export declare const RECORD_AHEAD_MS: number;
/** The most ids CouchDB purges in one request (`max_document_id_number`). */
export declare const PURGE_CHUNK = 100;
/**
 * What a one-time pairing code is kept as: a digest bound to the key it was offered for, so a code
 * printed for one opens nothing at another. `pairingCodeDigest` in `@cosys/peer`, byte for byte.
 */
export declare function pairingCodeDigest(ownerHex: string, code: string): string;
/**
 * What a record lists for one depositor: a digest of the depositor's key with the pass that only the
 * two of them can make. `@cosys/peer`'s `couch/pair.ts`, byte for byte, and `pairName` below too.
 */
export declare const depositorEntry: (depositorHex: string, passHex: string) => string;
/** What the mailbox two people share is named by. It does not follow from the entry. */
export declare const pairName: (passHex: string) => string;
/** What a request is answered with. */
export interface Answer {
    readonly status: number;
    readonly body: unknown;
}
/** As much of a request as the service reads. */
export interface ServiceRequest {
    readonly method?: string | undefined;
    readonly url?: string | undefined;
    readonly headers?: IncomingHttpHeaders;
}
/** CouchDB's answer to one call. */
export interface CouchAnswer {
    readonly status: number;
    readonly ok: boolean;
    readonly body: any;
}
/** A challenge that was asked for, as it was asked. */
export interface Challenge {
    readonly identity: string;
    readonly database: string;
    readonly role: Role;
    readonly expires: number;
}
/** What the service lends an extension, so that it shares its database, challenges and limits. */
export interface ServiceTools {
    readonly now: () => number;
    /** One call to CouchDB as its administrator. */
    couch(path: string, init?: RequestInit): Promise<CouchAnswer>;
    /** The challenge under this nonce, once: null if there is none, or it has expired. */
    takeChallenge(nonce: unknown): Challenge | null;
    /** The person's record, only if they signed it. */
    readVerifiedRecord(identityHex: string): Promise<SignedRecord | null>;
    ensureDirectory(): Promise<void>;
    /** Brings a mailbox's rules up to date (`rules.ts`). */
    ensureRules(database: string): Promise<void>;
    /** Whether this depositor has fewer than `quota` frames waiting there. */
    withinQuota(database: string, depositorHex: string, quota?: number): Promise<boolean>;
    /** The refusal for a caller who may not have one more mailbox made, or null. */
    mailboxRefusal(body: unknown, client: string): Answer | null;
    /** Counts a mailbox made for this caller. */
    noteMailboxMade(client: string): void;
    /** A token for one database, signed with the service's key. */
    mint(token: {
        readonly identityHex: string;
        readonly database: string;
        readonly role: Role;
        readonly allowFrom?: readonly string[];
        readonly memberRoles?: readonly string[];
    }): string;
}
/** What a host adds to the service: routes of its own, and rules on what the service does. */
export interface Extension {
    /** Answers a request before the service does, or gives null to leave it to the service. */
    answer?(request: ServiceRequest, body: unknown, client: string): Promise<Answer | null>;
    /** Takes over a request whose body is not JSON, before it is read. True when it did. */
    stream?(request: IncomingMessage, response: ServerResponse, cors: Record<string, string>): boolean;
    /** A reason not to make a mailbox for this token request, or null. */
    refuseMailbox?(body: unknown): Answer | null;
    /** What to keep beside a person's record, from what they sent with it. */
    besideRecord?(body: unknown): readonly unknown[];
}
/** What the service needs, and what a host may change. */
export interface MailboxServiceOptions {
    /** CouchDB, as the service reaches it, and its administrator as `user:password`. */
    readonly couchUrl: string;
    readonly couchAuth: string;
    /** The ES256 private key the tokens are signed with. CouchDB holds its public half. */
    readonly signingKeyPem: string;
    /** The name CouchDB knows that key by (`[jwt_keys]`, `ec:<name>`). Default `mailbox`. */
    readonly keyId?: string;
    /** The database that holds the signed records. Default `mailbox-directory`. */
    readonly directoryDatabase?: string;
    readonly fetch?: typeof globalThis.fetch;
    readonly now?: () => number;
    /** How long an uncollected frame is kept. Default `FRAME_WINDOW_MS`. */
    readonly frameTtlMs?: number;
    readonly mailboxesPerAddressPerDay?: number;
    /** The proxies whose `X-Forwarded-For` names the caller (`readTrustedProxies`). */
    readonly trustedProxies?: ReadonlySet<string>;
    /**
     * The 32-byte Ed25519 seed the service stamps frames' digests with (`stamp.ts`). Its public half is
     * what a receiver checks a stamp against. Without it, the service stamps nothing.
     */
    readonly stampingSeed?: Uint8Array;
    readonly extend?: (tools: ServiceTools) => Extension;
}
/** A running service's parts: answer a request, sweep on a timer, or serve over HTTP. */
export interface MailboxService {
    /** Answers one request, its body already parsed. `client` is the caller's address key. */
    handle(request: ServiceRequest, body: unknown, caller?: {
        readonly client?: string;
    }): Promise<Answer>;
    /** Purges the frames past their time, in every mailbox. Run it on a timer. */
    sweep(): Promise<{
        readonly swept: number;
        readonly incomplete?: number;
    }>;
    /** Makes a mailbox if there is none, and gives its database. */
    ensureMailbox(recipientHex: string, scopeHex: string): Promise<string>;
    ensureDirectory(): Promise<void>;
    /** Serves over HTTP. `corsOrigins` are the web origins a browser may call from. */
    listen(port: number, options?: {
        readonly corsOrigins?: readonly string[];
    }): Server;
}
/** Creates the service. It opens nothing until `listen`. */
export declare function createMailboxService(options: MailboxServiceOptions): MailboxService;
