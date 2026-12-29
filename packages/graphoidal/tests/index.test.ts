import { Algebra, equals, Laws, List, Maybe, pipe, Result } from '@cosys/func';
import { describe, expect, it } from 'vitest';

import {
  breadthFirst,
  type Category,
  categoryLaws,
  components,
  depthFirst,
  Graph,
  groupoidLaws,
  Hypergraph,
  interpret,
  oneObject,
  type Path,
  pathOf,
  paths,
  shortestPath,
  Space,
  topological,
  walkOf,
  walks,
} from '../src/index.ts';

const town = Result.getOrThrow(
  Graph.make({
    nodes: { a: 1, b: 2, c: 3, d: 4, far: 5 },
    edges: {
      ab: ['a', 'b', 1],
      bc: ['b', 'c', 1],
      ac: ['a', 'c', 5],
      cd: ['c', 'd', 1],
      ab2: ['a', 'b', 9],
    },
  }),
);
const looped = Result.getOrThrow(Graph.addEdge('da', { from: 'd', to: 'a', label: 1 })(town));

/** A small seeded generator, so a failure can be run again. */
const random = (seed: number) => (): number => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31;
  return seed / 2 ** 31;
};

const randomGraph = (seed: number, size: number, count: number): Graph.Graph<null, number> => {
  const next = random(seed);
  const pick = (): string => `${Math.floor(next() * size)}`;
  return Result.getOrThrow(
    Graph.make({
      nodes: Object.fromEntries(List.range(0, size).map((n) => [`${n}`, null])),
      edges: Object.fromEntries(
        List.range(0, count).map((i) => [
          `e${i}`,
          [pick(), pick(), Math.floor(next() * 9)] as const,
        ]),
      ),
    }),
  );
};

describe('a graph', () => {
  it('refuses an edge without both ends, or with a name in use', () => {
    expect(Graph.addEdge('x', { from: 'a', to: 'nowhere', label: 0 })(town)).toEqual(
      Result.fail({ type: 'missing-node', edge: 'x', node: 'nowhere' }),
    );
    expect(Graph.addEdge('ab', { from: 'a', to: 'b', label: 0 })(town)).toEqual(
      Result.fail({ type: 'duplicate-edge', edge: 'ab' }),
    );
    expect(Graph.make({ nodes: {}, edges: { x: ['a', 'a', 0] } }).type).toBe('fail');
  });

  it('leaves the one it was made from alone', () => {
    const before = structuredClone(town);
    const without = Graph.removeNode('b')(town);
    expect([...without.edges.keys()]).toEqual(['ac', 'cd']);
    expect([...Graph.removeEdge('ac')(town).edges.keys()]).toEqual(['ab', 'bc', 'cd', 'ab2']);
    expect(Graph.setNode('e', 'E')(town).nodes.get('e')).toBe('E');
    expect(equals(town, before)).toBe(true);
  });

  it('knows its neighbours, each once, whatever was asked before', () => {
    expect(Graph.outgoing('a')(town)).toEqual(['ab', 'ac', 'ab2']);
    expect(Graph.successors('a')(town)).toEqual(['b', 'c']);
    expect(Graph.predecessors('c')(town)).toEqual(['b', 'a']);
    expect(Graph.successors('a')(Graph.removeEdge('ac')(town))).toEqual(['b']);
    expect(Graph.successors('nowhere')(town)).toEqual([]);
  });

  it('reverses twice into itself, and maps like a functor', () => {
    expect(equals(Graph.reverse(Graph.reverse(town)), town)).toBe(true);
    expect(equals(Graph.mapEdges((n: number) => n)(town), town)).toBe(true);
    const f = (n: number): number => n + 1;
    const twice = pipe(town, Graph.mapNodes(f), Graph.mapNodes(String));
    expect(equals(twice, Graph.mapNodes((n: number) => String(f(n)))(town))).toBe(true);
  });
});

describe('search', () => {
  it('goes near first or deep first', () => {
    const g = Result.getOrThrow(
      Graph.make({
        nodes: { a: 0, b: 0, c: 0, d: 0 },
        edges: { ab: ['a', 'b', 0], ac: ['a', 'c', 0], bd: ['b', 'd', 0], da: ['d', 'a', 0] },
      }),
    );
    expect(breadthFirst('a')(g)).toEqual(['a', 'b', 'c', 'd']);
    expect(depthFirst('a')(g)).toEqual(['a', 'b', 'd', 'c']);
    expect(breadthFirst('nowhere')(g)).toEqual([]);
    expect(depthFirst('nowhere')(g)).toEqual([]);
  });

  it('finds the groups', () => expect(components(town)).toEqual([['a', 'b', 'c', 'd'], ['far']]));

  it('counts edges, or costs when it is told them', () => {
    const cheapest = shortestPath('a', 'd', (e: { label: number }) => e.label)(town);
    expect(shortestPath('a', 'd')(town)).toEqual(
      Maybe.just({ from: 'a', to: 'd', edges: ['ac', 'cd'] }),
    );
    expect(cheapest).toEqual(Maybe.just({ from: 'a', to: 'd', edges: ['ab', 'bc', 'cd'] }));
    expect(shortestPath('d', 'a')(town)).toEqual(Maybe.nothing);
    expect(shortestPath('a', 'a')(town)).toEqual(Maybe.just({ from: 'a', to: 'a', edges: [] }));
    expect(() => shortestPath('a', 'd', () => -1)(town)).toThrow(RangeError);
    expect(() => shortestPath('a', 'd', () => NaN)(town)).toThrow(RangeError);
  });

  it('agrees with Floyd and Warshall on random graphs', () => {
    for (const seed of List.range(1, 31)) {
      const g = randomGraph(seed, 9, 20);
      const ids = [...g.nodes.keys()];
      const table = new Map(
        ids.flatMap((a) => ids.map((b) => [`${a} ${b}`, a === b ? 0 : Infinity])),
      );
      const get = (a: string, b: string): number => table.get(`${a} ${b}`) as number;
      for (const e of g.edges.values())
        table.set(`${e.from} ${e.to}`, Math.min(get(e.from, e.to), e.label));
      for (const k of ids)
        for (const a of ids)
          for (const b of ids) table.set(`${a} ${b}`, Math.min(get(a, b), get(a, k) + get(k, b)));
      const cost = interpret(Algebra.sum, (e: { label: number }) => e.label)(g);
      for (const a of ids)
        for (const b of ids) {
          const found = shortestPath(a, b, (e: { label: number }) => e.label)(g);
          expect(
            Maybe.match({ just: cost, nothing: () => Infinity })(found),
            `${seed}: ${a} to ${b}`,
          ).toBe(get(a, b));
          if (found.type === 'just') expect(pathOf(a, found.value.edges)(g)).toEqual(found);
        }
    }
  });

  it('puts causes before effects, or shows a real cycle', () => {
    expect(topological(town)).toEqual(Result.pass(['a', 'far', 'b', 'c', 'd']));
    let cycles = 0;
    for (const seed of List.range(1, 61)) {
      const g = randomGraph(seed, 8, 7);
      const r = topological(g);
      if (r.type === 'pass') {
        const order = r.value;
        expect([...order].sort()).toEqual([...g.nodes.keys()].sort());
        for (const e of g.edges.values())
          expect(order.indexOf(e.from)).toBeLessThan(order.indexOf(e.to));
      } else {
        cycles += 1;
        const { nodes } = r.error;
        expect(nodes.length).toBeGreaterThan(0);
        nodes.forEach((n, i) =>
          expect(Graph.successors(n)(g)).toContain(nodes[(i + 1) % nodes.length]),
        );
      }
    }
    expect(cycles).toBeGreaterThan(5);
    expect(cycles).toBeLessThan(55);
  });
});

describe('categories', () => {
  const p = (start: string, ...edges: string[]): Path =>
    pipe(
      pathOf(start, edges)(looped),
      Result.fromMaybe(() => 'no path'),
      Result.getOrThrow,
    );
  const samples = [
    p('a'),
    p('a', 'ab'),
    p('a', 'ab2'),
    p('b', 'bc', 'cd'),
    p('c', 'cd', 'da'),
    p('d', 'da'),
  ];

  it('paths keep the laws of a category, and walks those of a groupoid', () => {
    expect(categoryLaws(paths, samples)).toEqual([]);
    const some = samples.map(walkOf);
    const back = some.map(walks.inverse);
    const longer = [...some, ...back].flatMap((f) =>
      [...some, ...back].flatMap((g) =>
        Maybe.match({ just: (w: typeof f) => [w], nothing: () => [] })(walks.andThen(f, g)),
      ),
    );
    expect(groupoidLaws(walks, [...some, ...back])).toEqual([]);
    expect(groupoidLaws(walks, longer)).toEqual([]);
  });

  it('two edges between the same nodes do not cancel', () => {
    const there = walkOf(p('a', 'ab'));
    const back = walks.inverse(walkOf(p('a', 'ab2')));
    expect(walks.andThen(there, back)).toMatchObject({
      value: { from: 'a', to: 'a', steps: { length: 2 } },
    });
  });

  it('refuses paths that do not meet, and edges that do not follow', () => {
    expect(paths.andThen(p('a', 'ab'), p('d', 'da'))).toEqual(Maybe.nothing);
    expect(pathOf('a', ['bc'])(town)).toEqual(Maybe.nothing);
    expect(pathOf('nowhere', [])(town)).toEqual(Maybe.nothing);
  });

  it('gives a path the combined meaning of its parts', () => {
    const cost = interpret(Algebra.sum, (e: { label: number }) => e.label)(looped);
    for (const f of samples)
      for (const g of samples) {
        const both = paths.andThen(f, g);
        if (both.type === 'just') expect(cost(both.value)).toBe(cost(f) + cost(g));
      }
    expect(() => cost({ from: 'a', to: 'b', edges: ['none'] })).toThrow(RangeError);
  });

  it('sees a monoid as a category, and catches one that is not', () => {
    expect(categoryLaws(oneObject(Algebra.text), ['', 'a', 'bc'])).toEqual([]);
    const lossy: Category<string, Path> = { ...paths, andThen: (_, g) => Maybe.just(g) };
    expect(categoryLaws(lossy, samples).map((v) => v.law)).toContain('right identity');
  });
});

describe('a hypergraph', () => {
  const clubs = Result.getOrThrow(
    Hypergraph.make({
      nodes: { ana: 1, bo: 2, cy: 3, di: 4 },
      edges: { chess: [['ana', 'bo'], 'x'], go: [['bo', 'cy'], 'y'], none: [[], 'z'] },
    }),
  );

  it('refuses a member it does not know', () => {
    expect(Hypergraph.make({ nodes: { a: 1 }, edges: { e: [['a', 'b'], 0] } })).toEqual(
      Result.fail({ type: 'missing-node', edge: 'e', node: 'b' }),
    );
  });

  it('is its dual turned over twice, lonely nodes and empty edges included', () => {
    expect(Hypergraph.memberships('bo')(clubs)).toEqual(['chess', 'go']);
    expect([...(Hypergraph.dual(clubs).edges.get('bo')?.members ?? [])]).toEqual(['chess', 'go']);
    expect(equals(Hypergraph.dual(Hypergraph.dual(clubs)), clubs)).toBe(true);
  });

  it('becomes a graph with one arrow for each membership', () => {
    const g = Hypergraph.levi(clubs);
    expect([g.nodes.size, g.edges.size]).toEqual([7, 4]);
    expect(components(g).map((c) => c.length)).toEqual([5, 1, 1]);
  });
});

describe('space', () => {
  it('moves form a group, exact in time', () => {
    const now = 1_766_707_200_123_456_789n;
    const moves = [Space.point(0, 0), Space.point(1, -2, 3, now), Space.point(5, 5, 5, -1n)];
    expect(Laws.group(Space.translation, moves)).toEqual([]);
    expect(Space.translation.combine(Space.point(0, 0, 0, now), Space.point(0, 0, 0, 1n)).t).toBe(
      now + 1n,
    );
    expect(Space.distance(Space.point(0, 0), Space.point(3, 4))).toBe(5);
  });

  it('a grid joins open neighbours, and a path goes round a wall', () => {
    expect(Space.grid(3, 3).edges.size).toBe(24);
    const walled = Space.grid(3, 3, (x, y) => x !== 1 || y === 2);
    const found = shortestPath(Space.cell(0, 0), Space.cell(2, 0))(walled);
    expect(Maybe.map((p: Path) => p.edges.length)(found)).toEqual(Maybe.just(6));
  });
});
