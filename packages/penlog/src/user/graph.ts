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

import type { Part } from '../kernel/log.ts';
import type { Settled } from './answer.ts';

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

const textOf = ({ from, role, to }: GraphLink): string => JSON.stringify([from, role, to]);

/** Each link once, in one order, whichever engine gave them. */
export function inOrder(links: readonly GraphLink[]): GraphLink[] {
  const byText = new Map(
    links.map(({ from, role, to }) => {
      const link = { from, role, to };
      return [textOf(link), link] as const;
    }),
  );
  return [...byText].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, link]) => link);
}

/** A graph in memory, for a log whose links fit there, and to hold another engine to. */
export function memoryGraph(): Graph {
  const tiles = new Set<string>();
  const ends = { out: new Map<string, GraphLink[]>(), in: new Map<string, GraphLink[]>() };
  const known = new Set<string>();
  const step = (ids: Iterable<string>, { way, roles }: GraphQuery): GraphLink[] =>
    [...ids].flatMap((id) =>
      (ends[way].get(id) ?? []).filter((x) => !roles || roles.includes(x.role)),
    );
  return {
    taken: async () => new Set(tiles),
    take: async (tile, _, links) => {
      tiles.add(tile);
      for (const link of links) {
        const text = textOf(link);
        if (known.has(text)) continue;
        known.add(text);
        for (const [map, end] of [
          [ends.out, link.from],
          [ends.in, link.to],
        ] as const)
          if (!map.get(end)?.push(link)) map.set(end, [link]);
      }
    },
    links: async (q) => inOrder(step(new Set(q.ids), q)),
    reach: async (q) => {
      const seen = new Set<string>();
      let next = [...new Set(q.ids)];
      while (next.length > 0) {
        const found = step(next, q).map((x) => (q.way === 'out' ? x.to : x.from));
        next = [...new Set(found)].filter((id) => !seen.has(id));
        for (const id of next) seen.add(id);
      }
      return [...seen].sort();
    },
  };
}

const settled = <T>(value: T): Settled<T> => ({
  standing: 'settled',
  value,
  redacted: [],
  moved: [],
});

/**
 * Asks a graph engine about a log, after giving it what the log has and it lacks. To ask about an earlier point,
 * give it `await log.asOf(point)` and an empty graph.
 */
export class LogGraph {
  private readonly log: Followed;
  private readonly graph: Graph;
  private readonly concepts: readonly string[] | undefined;
  private seen: Set<string> | null = null;

  /** With `concepts`, only their records are followed. Use a graph of its own for each such choice. */
  constructor(options: {
    readonly log: Followed;
    readonly graph: Graph;
    readonly concepts?: readonly string[];
  }) {
    this.log = options.log;
    this.graph = options.graph;
    this.concepts = options.concepts;
  }

  /** Gives the engine every tile it lacks. It can stop halfway, and every question does it first. */
  async follow(): Promise<void> {
    this.seen ??= new Set(await this.graph.taken());
    for await (const { tile, rows } of this.log.unread(this.seen, this.concepts)) {
      const idAt = (at: number): string => tile.ids[at] as string;
      await this.graph.take(
        tile.id,
        rows.map((at) => ({ id: idAt(at), kind: tile.concept })),
        inOrder(
          rows.flatMap((at) =>
            tile.refs(at).map(({ role, target }) => ({ from: idAt(at), role, to: target })),
          ),
        ),
      );
      this.seen.add(tile.id);
    }
  }

  /** The links of these records, one step out or in. */
  async links(q: GraphQuery): Promise<Settled<GraphLink[]>> {
    await this.follow();
    return settled(await this.graph.links(q));
  }

  /** Every record that can be reached from these. */
  async reach(q: GraphQuery): Promise<Settled<string[]>> {
    await this.follow();
    return settled(await this.graph.reach(q));
  }

  /**
   * Why a record is so, or with `way: 'in'` what it affects: every link on every path from it. For
   * records made from others, give the role `MADE_FROM`.
   */
  async lineage(q: GraphQuery): Promise<Settled<GraphLink[]>> {
    await this.follow();
    const ids = [...new Set([...q.ids, ...(await this.graph.reach(q))])];
    return settled(await this.graph.links({ ...q, ids }));
  }
}
