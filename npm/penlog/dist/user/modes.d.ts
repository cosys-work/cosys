/**
 * Reading what tables read badly: JSON and versions. Arrays, vectors and time series are beside this.
 * Each keeps the line SQL keeps.
 *
 * @module
 */
import type { Rec } from '@cosys/meta';
import type { Readable } from '../kernel/log.js';
import { type AsHeld, type Settled } from './answer.js';
import { type Json } from './json.js';
/** The records of a concept whose body holds the pattern. */
export declare function containing(log: Readable, concept: string, pattern: Json): Promise<Settled<Rec[]>>;
/** Whose versions to read, of which concept, and as of when. */
export interface VersionQuery {
    readonly concept: string;
    readonly entity: string;
    /** Only records stamped at or before this. */
    readonly asOf?: number;
}
/** Every version of an entity, oldest first. A redacted one is no longer known to be the entity's. */
export declare const versions: (log: Readable, q: VersionQuery) => Promise<Settled<Rec[]>>;
/**
 * The versions that nothing held here supersedes or ends. More than one means two were written apart, and nobody
 * has chosen. A record that supersedes one of them may still arrive. What a redacted record superseded
 * stays superseded: a redaction does not bring an old version back. Neither does ending the version after it.
 */
export declare function heads(log: Readable, q: VersionQuery): Promise<AsHeld<Rec[]>>;
