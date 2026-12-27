/**
 * A bridge on the estate's network: its directory record, deposits into patients' mailboxes, and
 * collection from its own.
 * @module
 */
import { type DeviceIdentity, type Mailbox, type MailboxAddress } from '@cosys/peer';
/**
 * A bridge on the estate's network (ADR-22 §1, §4): the same provisioning service, directory and
 * CouchDB mailbox a phone uses, reached the same way, with nothing in the estate changed for it
 * but the one-time intake (`server/provision.mjs`).
 *
 * - **Its record** is signed by the bridge key and says who may deposit to it: every patient
 *   paired with it, and, through the intake group, whoever presents a code it offered.
 * - **It deposits** into a patient's mailbox as any depositor does, sealed to the patient's
 *   certified mailbox key from the patient's own signed record.
 * - **It collects** its intake group and one mailbox per paired patient, purging what it read.
 */
export interface BridgeNetwork {
    /**
     * Publishes the bridge's signed directory record: `patients` may deposit to it, and each offer
     * not yet expired (`expiresAt` in milliseconds since the epoch) opens the intake group to its
     * code.
     */
    publish(patients: readonly string[], offers: readonly {
        readonly digest: string;
        readonly expiresAt: number;
        readonly reusable?: boolean;
    }[]): Promise<void>;
    /** The patient's mailbox address, from their directory record. */
    addressOf(patient: string): Promise<MailboxAddress>;
    /** The patient's mailbox, as this bridge deposits to it. */
    depositTo(patient: string): Mailbox;
    /** The intake group first, then each paired patient's mailbox. */
    inbound(patients: readonly string[]): readonly Mailbox[];
}
/** The group a code's deposit lands in: the one group a bridge's record names. */
export declare const INTAKE_GROUP = "1";
/** Where the estate's services are, and the identity the bridge reaches them with. */
export interface BridgeNetworkOptions {
    /** The bridge's identity: it signs the bridge's record and its requests for tokens. */
    readonly identity: DeviceIdentity;
    /** The provisioning service and directory. */
    readonly serviceUrl: string;
    /** The CouchDB the mailboxes are on. */
    readonly mailboxUrl: string;
    /** The `fetch` to use; the global one when absent. */
    readonly fetch?: typeof globalThis.fetch;
    /** The clock, in milliseconds since the epoch; `Date.now` when absent. */
    readonly now?: () => number;
}
/** Creates a bridge's network over the two URLs; a trailing slash on either is ignored. */
export declare function createBridgeNetwork(options: BridgeNetworkOptions): BridgeNetwork;
/** The bridge's key as hex, the way its directory entry and its rows name it. */
export declare const bridgeKeyOf: (identity: DeviceIdentity) => string;
