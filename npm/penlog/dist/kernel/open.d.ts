/**
 * `PenLog`, the one class to open a log with. It is `@cosys/meta`'s own, which holds records in memory;
 * loading this package gives its `open` a place to keep them. What is given says which kind of log it is: with
 * a vault every record is encrypted and signed, and without one it is open. What the engine
 * holds already has to agree, so a vault that was forgotten is an error and never an open log.
 *
 * @module
 */
import { PenLog as InMemory } from '@cosys/meta';
import { Log, type LogOptions } from './log.js';
import { SealedLog, type SealedLogOptions } from './sealed.js';
/** A log whose records are open. */
export interface PlainOptions extends LogOptions {
    /** `null` to hold a sealed log's records without its keys, as a relay does. They stay closed, so it takes no `content`. */
    readonly vault?: null;
}
/**
 * How `PenLog.open` chooses the log to give: a vault makes it a `SealedLog`, and no vault makes it a `Log`.
 * It throws a `PenError` when the engine already holds the other kind, but for a sealed log opened with
 * `vault: null` to hold it unread.
 */
export interface OpensPenLog {
    /** With a vault: every record is encrypted under a key of its own and signed, and can be redacted. */
    open(options: SealedLogOptions): Promise<SealedLog>;
    /** Without a vault: records are kept as they are given. */
    open(options: PlainOptions): Promise<Log>;
}
/**
 * The class to open a log with. It is the `PenLog` of `@cosys/meta`, whose own records stay in memory, and
 * importing this package gives its `open` an engine to keep them in.
 */
export declare const PenLog: Omit<typeof InMemory, 'open' | 'prototype'> & OpensPenLog;
export type PenLog<B = unknown> = InMemory<B>;
