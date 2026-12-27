import { type MailboxAddress } from '../mailbox.js';
import type { DeviceIdentity } from '../identity.js';
import { pilotMailboxName, type ErasureAnswer, type ProvisioningOptions, type PilotKey } from './provisioning.js';
/**
 * The pilot mailbox, from the device's side (ADR-12 §M1, §M2, §M5).
 *
 * Telemetry is a depositor on the mailbox and nothing else, so this is the smallest client in
 * the package: consent, revoke, and one deposit per day into `mbx-pilot-<telemetry key>`. It is
 * built from the pieces relationship mail already uses (the provisioning exchange, `CouchClient`
 * and the static-key seal) rather than beside them, because §M1's whole argument is that
 * telemetry wants a subset of what the mailbox already does. A second HTTP client or a second
 * sealing mode would be the thing that argument exists to avoid.
 *
 * ## Why this is not `createCouchMailbox`
 *
 * Two differences, both real. A pilot mailbox is named for its depositor rather than for a
 * relationship (`mailboxDatabaseName` has no form for it, and should not grow one: a scope is a
 * patient's decision about who may see whom, and this is not that). And a deposit here carries
 * **its own id**, one per day, which is what makes a retry idempotent at the server: a second
 * write under the same id is a conflict, not a second batch, so a phone that lost the response
 * to a successful deposit and tries again does not double-count a day.
 *
 * ## It names no host
 *
 * `service` and `mailbox` are parameters with no default, like every URL in this package, so
 * `scripts/check-no-egress.mjs`'s rule holds here too.
 */
export interface PilotClientOptions extends Omit<ProvisioningOptions, 'server'> {
    /** The provisioning service: `/challenge`, `/token`, `/pilot-consent`, `/pilot-revoke`. */
    readonly service: string;
    /** CouchDB itself, where `mbx-pilot-<key>` lives. Same hostname, different port or path. */
    readonly mailbox: string;
}
/** What a deposit did. `already-held` is success: the server has that day under that id. */
export type PilotDepositResult = 'stored' | 'already-held';
/** The device's side of the pilot mailbox: consent, revoke, the daily deposit, and erasure. */
export interface PilotClient {
    /** Puts this key on the pilot's deposit allowlist and creates its mailbox. */
    consent(key: PilotKey): Promise<void>;
    /** Takes this key off the pilot allowlist; after it the service issues the key no token. */
    revoke(key: PilotKey): Promise<void>;
    /**
     * Deposits one sealed blob under `id`, one id per day. A repeat under the same id answers
     * `already-held`; a bad id, an oversized blob or a refusal throws.
     */
    deposit(key: PilotKey, id: string, blob: Uint8Array): Promise<PilotDepositResult>;
    /**
     * Erasure by capability (ADR-17 §3, §10; 2026-09-27): the archive's content key for this
     * telemetry key is destroyed, its rows deleted, and the holder answers with one signed
     * receipt, which the caller verifies. Works after revoke, when the key is gone from the phone.
     */
    erase(subject: Uint8Array, capability: Uint8Array): Promise<ErasureAnswer>;
}
/**
 * A `PilotClient` over the provisioning service at `options.service` and CouchDB at
 * `options.mailbox`.
 */
export declare function createPilotClient(options: PilotClientOptions): PilotClient;
/**
 * Seals one payload for the pilot's recipient, as one blob.
 *
 * **The same seal relationship mail uses**, unchanged: a one-sided session to a static,
 * certified mailbox key (ADR-14 finding 4), carrying one `chunk` message. No new message type,
 * because the only reader is the operator's own tool over the archive, and a protocol change for a
 * reader that never meets a phone would be a change every phone has to carry.
 *
 * The telemetry key signs the handshake. It has no `deviceId` and gets a fixed one here: a
 * `DeviceIdentity`'s id never goes on the wire (`encodeHandshake` names the key, the ephemeral,
 * the nonce and the signature), so this is a type obligation and not a disclosure.
 */
export declare function sealPilotFrame(key: PilotKey, to: MailboxAddress, payload: Uint8Array, sessionId: string): Promise<Uint8Array>;
/** The archive reader's half: opens a pilot frame with the recipient's identity. */
export declare function openPilotFrame(recipient: DeviceIdentity, blob: Uint8Array): Promise<{
    readonly sender: Uint8Array;
    readonly payload: Uint8Array;
}>;
export { pilotMailboxName };
