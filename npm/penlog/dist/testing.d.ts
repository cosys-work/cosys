/**
 * What an engine and a remote owe PenLog, as seeded laws. When they return, everything above gives
 * the answers it gives in memory.
 *
 * @module
 */
import type { Content } from './kernel/sealed.js';
import { type Engine } from './kernel/engine.js';
import type { Remote } from './kernel/remote.js';
import { type Graph } from './user/graph.js';
/**
 * Which random runs a law is tried on. A law that fails names its seed, and the same seed gives the same runs
 * again.
 */
export interface LawOptions {
    readonly seed?: number;
    readonly runs?: number;
}
/**
 * Runs on fresh engines from `open`: a read and a range give what a map in memory gives; a write that
 * names a held key adds nothing at all and throws a `PenError`; writes made at once all arrive or are
 * refused, and never land twice.
 */
export declare function engineLaws(open: () => Promise<Engine>, options?: LawOptions): Promise<void>;
/**
 * Runs on an empty remote: a tile comes back as it was put, putting it again changes nothing, and a
 * list names every one.
 */
export declare function remoteLaws(remote: Remote, options?: LawOptions): Promise<void>;
/**
 * Runs on fresh graphs from `open`: over random links, with rings, links to records not held and links
 * said twice, every question gets the answer that `memoryGraph` gives, after every tile and also when
 * two tiles are taken at once.
 */
export declare function graphLaws(open: () => Promise<Graph>, options?: LawOptions): Promise<void>;
/** For a test whose subject is not what its records hold: takes any content as it comes. An app reads its own with a schema. */
export declare const anything: (_concept: string, content: Content) => Content;
