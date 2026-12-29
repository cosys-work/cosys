import { type KeyFor } from '../deps.js';
import type { DeviceIdentity } from '../identity.js';
import type { MailboxReceipt } from '../mailbox.js';
import type { TokenSource } from './client.js';
import { type MailboxScope } from './mailbox.js';
/**
 * The client half of the provisioning service (ADR-15 §2).
 *
 * `server/provision.mjs` is the only part of the estate that knows anything: it issues a nonce,
 * verifies an Ed25519 signature over it, and mints a short-lived ES256 token scoped to one
 * database and one role. Until now the only thing that performed that exchange was an
 * integration test doing it by hand with `node:crypto` — so the protocol had a server and no
 * client, and every reader had to take on trust that a phone could speak it.
 *
 * ## It names no host
 *
 * `scripts/check-no-egress.mjs` asserts that this package names no hostname, *"so that every
 * host it can ever reach arrives as injected configuration a reviewer sees"*. `server` is a
 * parameter, `fetch` is a parameter, and there is no default for the first.
 *
 * ## A signature is the whole account system
 *
 * There is no password, no session and no recovery, because a key that can sign is a key that
 * can collect its own mail and a key that cannot is nobody. What that costs is that **every**
 * request here needs the identity's secret — which is why this takes a `DeviceIdentity` rather
 * than a token, and why it lives behind `src/lib/peer.ts` where a screen cannot reach it.
 */
/** A request the provisioning service refused, or answered without what was asked for. */
export declare class ProvisioningError extends Error {
    /**
     * The HTTP status the service answered with, or 502 when its answer lacked the nonce or the token
     * asked for.
     */
    readonly status: number;
    /** The service's answer body, when it sent JSON. Only the erasure path reads it. */
    readonly body: unknown;
    /**
     * `message` is the service's own `error` text when it sent one; `body` is its parsed JSON answer,
     * or null.
     */
    constructor(status: number, message: string, body?: unknown);
}
/**
 * What the service answered an erasure request with (security review, finding E, 2026-09-27).
 * A status as well as a body, because the caller treats them differently: 200 is a receipt to
 * verify, 410 is "erased, and the receipt has expired", any other 4xx is a refusal to back off
 * from, and a 5xx is the service asking to be tried again. A network failure still throws.
 */
export interface ErasureAnswer {
    /**
     * The HTTP status: 200 for a receipt, 410 for erased with the receipt expired, any other code a
     * refusal or a retry.
     */
    readonly status: number;
    /** The service's parsed JSON answer, or null. On a 200 it is the signed receipt, unverified. */
    readonly body: unknown;
}
/** What a token lets its holder do with one mailbox: deposit into it, or collect from it. */
export type MailboxRole = 'deposit' | 'collect';
/** What `createProvisioningClient` needs. `server` has no default. */
export interface ProvisioningOptions {
    /** The service's base URL, no trailing slash. Configuration, never a constant here. */
    readonly server: string;
    /** Injected so tests need no server and the app needs no polyfill. */
    readonly fetch?: typeof globalThis.fetch;
    /** Bounds every request. A phone on a Nepali carrier is not a fast server. */
    readonly timeoutMs?: number;
    /** The clock, in ms, that judges when a held token is nearly spent. Default `Date.now`. */
    readonly now?: () => number;
    /**
     * The relay pass this phone holds, and the endpoint it was minted for, or null when it holds
     * none (founder, 2026-10-24; ADR-15 §3). Sent with each request that may make a mailbox, so
     * that a service requiring one (`TAPP_RELAY_ACCEPT=play-integrity`) makes it. A service that
     * does not require one ignores it. Absent, nothing is sent.
     */
    readonly relayPass?: () => Promise<RelayPassProof | null>;
}
/** A relay pass and the endpoint id it is bound to (`relay-pass.ts`). */
export interface RelayPassProof {
    readonly pass: string;
    readonly endpointId: string;
}
/** Which mailbox a token is for, and in which role. */
export interface MailboxTarget {
    /** Deposit into the mailbox, or collect from it. */
    readonly role: MailboxRole;
    /** Whose mailbox. For `collect` this is the caller's own identity. */
    readonly recipient: Uint8Array;
    /** Which of that recipient's mailboxes (ADR-16 §2: one per relationship by default). */
    readonly scope: MailboxScope;
}
/** The intake a pairing code opens (ADR-22 §4), and the code. */
export interface IntakeTarget {
    /** Whose intake: the bridge's identity key. */
    readonly recipient: Uint8Array;
    /** The group the bridge's record offers the code into. */
    readonly scope: MailboxScope;
    /** The one-time pairing code. It travels to the service once, and to nobody else. */
    readonly code: string;
}
/**
 * What signing a challenge needs, and nothing more: a key pair of any role. The service's own
 * requests say whose they take, `IdentityKey` or `PilotKey`.
 */
export interface SigningKey {
    readonly publicKey: Uint8Array;
    readonly secretKey: Uint8Array;
}
/** The device identity's signing half, for the requests a device makes as itself. */
export type IdentityKey = Pick<DeviceIdentity, 'publicKey' | 'secretKey'>;
/**
 * The pilot's telemetry key (ADR-12 §M1), which is deliberately *not* a device identity: it has
 * no `deviceId`, is not the patient's peer key, and is used for the pilot mailbox and nothing
 * else. As a type (PLAN M30-4 (b)), a device identity does not fit where it is asked for, and it
 * does not fit where an identity is.
 */
export interface PilotKey {
    readonly publicKey: KeyFor<'telemetry'>;
    readonly secretKey: KeyFor<'telemetry'>;
}
/** ADR-12 §M2: one database per enrolled device, named for its telemetry key. */
export declare const PILOT_MAILBOX_PREFIX = "mbx-pilot-";
/**
 * The pilot mailbox's database name for one telemetry key: `PILOT_MAILBOX_PREFIX` and the key in
 * lowercase hex.
 */
export declare function pilotMailboxName(telemetryKey: Uint8Array): string;
/** What `createProvisioningClient` returns. Each method is described where it is implemented. */
export interface ProvisioningClient {
    /** Puts this key on the pilot's deposit allowlist and creates its mailbox. */
    pilotConsent(key: PilotKey): Promise<void>;
    /**
     * Asks for erasure of what the pilot archive holds under `subject`; answers the status and the
     * receipt, unverified.
     */
    pilotErase(subject: Uint8Array, capability: Uint8Array): Promise<ErasureAnswer>;
    /**
     * Takes this key off the pilot allowlist, and the service purges what it still held undelivered.
     */
    pilotRevoke(key: PilotKey): Promise<void>;
    /** A deposit-only token source for this key's own pilot mailbox. */
    pilotTokenSource(key: PilotKey): TokenSource;
    /** One token for `target`, minted now. */
    token(identity: DeviceIdentity, target: MailboxTarget): Promise<string>;
    /** A token source for `target` that mints once and reuses the token until it is nearly spent. */
    tokenSource(identity: DeviceIdentity, target: MailboxTarget): TokenSource;
    /**
     * Leaves one sealed frame in a bridge's intake, by a one-time pairing code the bridge offered. The
     * service writes it and spends the code; no token is given out. A refusal, or a frame that was not
     * stored, leaves the code good.
     */
    depositWithCode(identity: DeviceIdentity, target: IntakeTarget, blob: Uint8Array): Promise<void>;
    /** Tells the service where this phone's poke goes, or that it goes nowhere (`null`). */
    registerPushToken(identity: IdentityKey, token: string | null): Promise<void>;
    /** Asks the service to wake one recipient's phone; resolves to whether a poke was sent. */
    poke(identity: IdentityKey, recipient: Uint8Array): Promise<boolean>;
    /** Removes collected frames from this identity's mailbox in `scope`, through the service. */
    purge(identity: DeviceIdentity, receipts: readonly MailboxReceipt[], scope: MailboxScope): Promise<void>;
}
/**
 * The client of the provisioning service at `options.server`. Each request is JSON, bounded by
 * `timeoutMs` (default 15 seconds), and a refusal throws `ProvisioningError`.
 */
export declare function createProvisioningClient(options: ProvisioningOptions): ProvisioningClient;
