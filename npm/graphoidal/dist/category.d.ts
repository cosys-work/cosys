import { Laws, Maybe, type Monoid } from '@cosys/func';
import type { Edge, Graph, Id } from './graph.js';
/**
 * Things (`Ob`) and arrows between them (`Ar`). Arrows that meet end to start compose into one, and
 * every thing has an arrow to itself that adds nothing.
 */
export interface Category<Ob, Ar> {
    /** Where an arrow starts. */
    readonly from: (arrow: Ar) => Ob;
    /** Where an arrow ends. */
    readonly to: (arrow: Ar) => Ob;
    /** The arrow from a thing to itself that adds nothing. */
    readonly identity: (ob: Ob) => Ar;
    /** First `f`, then `g`: nothing when `f` does not end where `g` starts. */
    readonly andThen: (f: Ar, g: Ar) => Maybe.Maybe<Ar>;
}
/** A category where every arrow can be undone. */
export interface Groupoid<Ob, Ar> extends Category<Ob, Ar> {
    /** The arrow that undoes this one. */
    readonly inverse: (arrow: Ar) => Ar;
}
/** A route through a graph: where it starts, where it ends, and the edges it takes, in order. */
export interface Path {
    /** The node it starts at. */
    readonly from: Id;
    /** The node it ends at. */
    readonly to: Id;
    /** The edges it takes, in order. */
    readonly edges: readonly Id[];
}
/** The path that stays where it is. */
export declare const stay: (node: Id) => Path;
/**
 * The free category on a graph: its things are the nodes, its arrows are the paths. The graph
 * gives the single steps, and this adds every way of following one after another.
 */
export declare const paths: Category<Id, Path>;
/** The path from `start` along these edges, if each one begins where the last one ended. */
export declare const pathOf: (start: Id, edges: readonly Id[]) => ((graph: Graph<unknown, unknown>) => Maybe.Maybe<Path>);
/**
 * Gives a path a meaning: choose one for each edge and a monoid to combine them. The answer respects
 * composition, so the meaning of a whole path is the meanings of its parts, combined.
 */
export declare const interpret: <E, A>(monoid: Monoid<A>, meaning: (edge: Edge<E>) => A) => (<N>(graph: Graph<N, E>) => (path: Path) => A);
/** One edge of a walk, taken along its arrow or against it. */
export interface Step {
    /** The edge taken. */
    readonly edge: Id;
    /** Whether it was taken along its arrow. */
    readonly forward: boolean;
}
/** A route that may go against the arrows. A step taken and at once undone is not kept. */
export interface Walk {
    /** The node it starts at. */
    readonly from: Id;
    /** The node it ends at. */
    readonly to: Id;
    /** The steps it takes, in order. */
    readonly steps: readonly Step[];
}
/** A path, as a walk that never turns back. */
export declare const walkOf: ({ from, to, edges }: Path) => Walk;
/** The free groupoid on a graph: its arrows are walks, and walking back undoes one. */
export declare const walks: Groupoid<Id, Walk>;
/** A monoid is a category with a single thing, whose arrows are the monoid's values. */
export declare const oneObject: <A>(monoid: Monoid<A>) => Category<null, A>;
/** Tries the laws of a category on every sample, and on every triple of them that composes. */
export declare const categoryLaws: <Ob, Ar>(C: Category<Ob, Ar>, samples: readonly Ar[]) => readonly Laws.Violation[];
/** The laws of a category, and that every arrow and its inverse come to nothing. */
export declare const groupoidLaws: <Ob, Ar>(G: Groupoid<Ob, Ar>, samples: readonly Ar[]) => readonly Laws.Violation[];
