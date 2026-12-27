import { Laws, Maybe, type Monoid } from '@cosys/func';

import type { Edge, Graph, Id } from './graph.ts';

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
export const stay = (node: Id): Path => ({ from: node, to: node, edges: [] });

/**
 * The free category on a graph: its things are the nodes, its arrows are the paths. The graph
 * gives the single steps, and this adds every way of following one after another.
 */
export const paths: Category<Id, Path> = {
  from: (p) => p.from,
  to: (p) => p.to,
  identity: stay,
  andThen: (f, g) =>
    f.to === g.from
      ? Maybe.just({ from: f.from, to: g.to, edges: [...f.edges, ...g.edges] })
      : Maybe.nothing,
};

/** The path from `start` along these edges, if each one begins where the last one ended. */
export const pathOf =
  (start: Id, edges: readonly Id[]): ((graph: Graph<unknown, unknown>) => Maybe.Maybe<Path>) =>
  (graph) => {
    if (!graph.nodes.has(start)) return Maybe.nothing;
    let to = start;
    for (const id of edges) {
      const edge = graph.edges.get(id);
      if (!edge || edge.from !== to) return Maybe.nothing;
      to = edge.to;
    }
    return Maybe.just({ from: start, to, edges });
  };

/**
 * Gives a path a meaning: choose one for each edge and a monoid to combine them. The answer respects
 * composition, so the meaning of a whole path is the meanings of its parts, combined.
 */
export const interpret =
  <E, A>(
    monoid: Monoid<A>,
    meaning: (edge: Edge<E>) => A,
  ): (<N>(graph: Graph<N, E>) => (path: Path) => A) =>
  (graph) =>
  (path) =>
    path.edges.reduce((total, id) => {
      const edge = graph.edges.get(id);
      if (!edge) throw new RangeError(`interpret: the graph has no edge ${id}`);
      return monoid.combine(total, meaning(edge));
    }, monoid.empty);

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
export const walkOf = ({ from, to, edges }: Path): Walk => ({
  from,
  to,
  steps: edges.map((edge) => ({ edge, forward: true })),
});

/** Drops steps that cancel where two reduced walks meet. */
const join = (a: readonly Step[], b: readonly Step[]): readonly Step[] => {
  let undone = 0;
  while (undone < a.length && undone < b.length) {
    const last = a[a.length - 1 - undone];
    const next = b[undone];
    if (last?.edge !== next?.edge || last?.forward === next?.forward) break;
    undone += 1;
  }
  return [...a.slice(0, a.length - undone), ...b.slice(undone)];
};

/** The free groupoid on a graph: its arrows are walks, and walking back undoes one. */
export const walks: Groupoid<Id, Walk> = {
  from: (w) => w.from,
  to: (w) => w.to,
  identity: (node) => ({ from: node, to: node, steps: [] }),
  andThen: (f, g) =>
    f.to === g.from
      ? Maybe.just({ from: f.from, to: g.to, steps: join(f.steps, g.steps) })
      : Maybe.nothing,
  inverse: ({ from, to, steps }) => ({
    from: to,
    to: from,
    steps: steps.map(({ edge, forward }) => ({ edge, forward: !forward })).reverse(),
  }),
};

/** A monoid is a category with a single thing, whose arrows are the monoid's values. */
export const oneObject = <A>(monoid: Monoid<A>): Category<null, A> => ({
  from: () => null,
  to: () => null,
  identity: () => monoid.empty,
  andThen: (f, g) => Maybe.just(monoid.combine(f, g)),
});

/** Tries the laws of a category on every sample, and on every triple of them that composes. */
export const categoryLaws = <Ob, Ar>(
  C: Category<Ob, Ar>,
  samples: readonly Ar[],
): readonly Laws.Violation[] => [
  ...samples.flatMap((f) => [
    ...Laws.check('left identity', [f], C.andThen(C.identity(C.from(f)), f), Maybe.just(f)),
    ...Laws.check('right identity', [f], C.andThen(f, C.identity(C.to(f))), Maybe.just(f)),
  ]),
  ...samples.flatMap((f) =>
    samples.flatMap((g) =>
      samples.flatMap((h) =>
        Laws.check(
          'associativity',
          [f, g, h],
          Maybe.flatMap((fg: Ar) => C.andThen(fg, h))(C.andThen(f, g)),
          Maybe.flatMap((gh: Ar) => C.andThen(f, gh))(C.andThen(g, h)),
        ),
      ),
    ),
  ),
];

/** The laws of a category, and that every arrow and its inverse come to nothing. */
export const groupoidLaws = <Ob, Ar>(
  G: Groupoid<Ob, Ar>,
  samples: readonly Ar[],
): readonly Laws.Violation[] => [
  ...categoryLaws(G, samples),
  ...samples.flatMap((f) => [
    ...Laws.check(
      'right inverse',
      [f],
      G.andThen(f, G.inverse(f)),
      Maybe.just(G.identity(G.from(f))),
    ),
    ...Laws.check('left inverse', [f], G.andThen(G.inverse(f), f), Maybe.just(G.identity(G.to(f)))),
  ]),
];
