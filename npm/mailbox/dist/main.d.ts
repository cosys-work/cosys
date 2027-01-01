#!/usr/bin/env node
/**
 * Runs the mailbox service from its environment.
 *
 * | variable | what it is | default |
 * | --- | --- | --- |
 * | `MAILBOX_COUCH_URL` | CouchDB, as the service reaches it | required |
 * | `MAILBOX_COUCH_AUTH` | its administrator, `user:password` | required |
 * | `MAILBOX_SIGNING_KEY` | path to the ES256 private key, PEM | required |
 * | `MAILBOX_KEY_ID` | the name CouchDB knows that key by | `mailbox` |
 * | `MAILBOX_STAMPING_KEY` | path to the 32-byte Ed25519 seed frames' digests are stamped with, hex | none: no stamps |
 * | `MAILBOX_PORT` | the port to listen on | 8787 |
 * | `MAILBOX_CORS_ORIGINS` | web origins a browser may call from, comma-separated | none |
 * | `MAILBOX_TRUSTED_PROXIES` | addresses or ranges whose `X-Forwarded-For` is believed | none |
 * | `MAILBOX_SWEEP_HOURS` | hours between sweeps of uncollected frames, or 0 for none | 6 |
 *
 * @module
 */
import { type MailboxServiceOptions } from './service.js';
/** The settings read from an environment. */
export interface MailboxConfig {
    readonly service: MailboxServiceOptions;
    readonly port: number;
    readonly corsOrigins: readonly string[];
    readonly sweepMs: number;
}
/**
 * Reads the settings, or throws an error that names every one that is missing or wrong. The error
 * never holds a setting's value.
 */
export declare function readConfig(env: Readonly<Record<string, string | undefined>>): MailboxConfig;
/** Starts the service and its sweep. */
export declare function start(config: MailboxConfig): void;
