/**
 * Which records lead to which. Every record names others by role, so a log is a graph, and a graph
 * engine can follow it. Such an engine gets each record's id, its kind and its links, and nothing of what a
 * record says or whose it is. So a sealed log can be followed as it is, and a redaction, which leaves
 * the links standing, takes nothing out of the graph.
 *
 * What can be reached only grows with the log, so every answer here is settled.
 *
 * @module
 */
import type { Part } from '../kernel/log.js';
import type { Settled } from './answer.js';
/** A record: its id, and its concept such as `reading@1`. */
export interface GraphNode {
    readonly id: string;
    readonly kind: string;
}
/** A record names another. The other may not be held yet. */
export interface GraphLink {
    readonly from: string;
    readonly role: string;
    readonly to: string;
}
/** Which way to go: to what a record names, or to what names it. */
export type Direction = 'out' | 'in';
/** Where to start in a graph, which way to go, and by which links. */
export interface GraphQuery {
    readonly ids: readonly string[];
    readonly way: Direction;
    /** Only links in these roles. All of them when absent. */
    readonly roles?: readonly string[];
}
/** What a graph engine owes, stated as `graphLaws` in `@cosys/penlog/testing`. */
export interface Graph {
    /** The tiles taken in. */
    taken(): Promise<ReadonlySet<string>>;
    /**
     * Takes in a tile, all of it or nothing. A record or a tile that is there already is kept once: a
     * record comes with all of its links, and with the same ones in every tile.
     */
    take(tile: string, nodes: readonly GraphNode[], links: readonly GraphLink[]): Promise<void>;
    /** The links of these records, one step. */
    links(q: GraphQuery): Promise<GraphLink[]>;
    /** Every record some steps away, with one of `ids` among them only when a link leads back to it. */
    reach(q: GraphQuery): Promise<string[]>;
}
/** A `Log` or a `SealedLog`, which gives its tiles closed, or what `asOf` gives of either. */
export interface Followed {
    unread(seen: ReadonlySet<string>, concepts?: readonly string[]): AsyncIterable<Part>;
}
/** Each link once, in one order, whichever engine gave them. */
export declare function inOrder(links: readonly GraphLink[]): GraphLink[];
/** A graph in memory, for a log whose links fit there, and to hold another engine to. */
export declare function memoryGraph(): Graph;
/**
 * Asks a graph engine about a log, after giving it what the log has and it lacks. To ask about an earlier point,
 * give it `await log.asOf(point)` and an empty graph.
 */
export declare class LogGraph {
    private readonly log;
    private readonly graph;
    private readonly concepts;
    private seen;
    /** With `concepts`, only their records are followed. Use a graph of its own for each such choice. */
    constructor(options: {
        readonly log: Followed;
        readonly graph: Graph;
        readonly concepts?: readonly string[];
    });
    /** Gives the engine every tile it lacks. It can stop halfway, and every question does it first. */
    follow(): Promise<void>;
    /** The links of these records, one step out or in. */
    links(q: GraphQuery): Promise<Settled<GraphLink[]>>;
    /** Every record that can be reached from these. */
    reach(q: GraphQuery): Promise<Settled<string[]>>;
    /**
     * Why a record is so, or with `way: 'in'` what it affects: every link on every path from it. For
     * records made from others, give the role `MADE_FROM`.
     */
    lineage(q: GraphQuery): Promise<Settled<GraphLink[]>>;
}
