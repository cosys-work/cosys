/**
 * What an engine and a remote owe PenLog, as seeded laws. When they return, everything above gives
 * the answers it gives in memory.
 *
 * @module
 */

import type { Content } from './kernel/sealed.ts';
import { gen, mulberry32, PenError } from '@cosys/meta';

import { memoryEngine, type Engine, type Entry } from './kernel/engine.ts';
import type { Remote } from './kernel/remote.ts';
import { tileId } from './kernel/tile.ts';
import { inOrder, memoryGraph, type Graph, type GraphLink } from './user/graph.ts';

/**
 * Which random runs a law is tried on. A law that fails names its seed, and the same seed gives the same runs
 * again.
 */
export interface LawOptions {
  readonly seed?: number;
  readonly runs?: number;
}

const failWith =
  (what: string, seed: number) =>
  (law: string, detail: unknown): never => {
    throw new Error(`${what} law failed: ${law} (seed ${seed}): ${JSON.stringify(detail)}`);
  };

const plain = (entries: readonly (Entry | null)[]): string =>
  JSON.stringify(entries.map((e) => e && [e[0], [...e[1]]]));

// Neighbours in key order, so a wrong bound on a range shows: `/` is just below `0`.
const KEYS = ['a/', 'a/b', 'a/b/c', 'a/b0', 'a0', 'a%2F', 'A/b', 'b/', "b/o'c", 'b/~'] as const;

/**
 * Runs on fresh engines from `open`: a read and a range give what a map in memory gives; a write that
 * names a held key adds nothing at all and throws a `PenError`; writes made at once all arrive or are
 * refused, and never land twice.
 */
export async function engineLaws(
  open: () => Promise<Engine>,
  options: LawOptions = {},
): Promise<void> {
  const seed = options.seed ?? 1;
  const r = mulberry32(seed);
  const fail = failWith('engine', seed);
  const refused = (e: unknown): boolean => {
    if (e instanceof PenError) return true;
    throw e;
  };
  for (let run = 0; run < (options.runs ?? 20); run++) {
    const engine = await open();
    const model = memoryEngine();
    const entry = (): Entry => [
      gen.pick(KEYS)(r),
      Uint8Array.from({ length: gen.int(0, 3)(r) }, () => gen.int(0, 255)(r)),
    ];
    const agrees = async (): Promise<void> => {
      const keys = [...KEYS, 'none'];
      const line = (vs: (Uint8Array | null)[]): string => plain(vs.map((v) => v && ['', v]));
      if (line(await engine.read(keys)) !== line(await model.read(keys)))
        fail('a read gives what was written', keys);
      for (const prefix of ['a/', 'a/b', 'a', 'b/', 'c/'])
        if (plain(await engine.range(prefix)) !== plain(await model.range(prefix)))
          fail('a range gives what begins with it, in order', prefix);
    };
    for (let i = 0; i < 6; i++) {
      const entries = [...new Map(Array.from({ length: gen.int(0, 3)(r) }, entry))];
      const want = await model.write(entries).then(() => false, refused);
      const got = await engine.write(entries).then(() => false, refused);
      if (want !== got)
        fail(
          'a held key refuses the whole write',
          entries.map(([k]) => k),
        );
      await agrees();
    }
    const at = async (i: number): Promise<boolean> =>
      engine
        .write([
          ['race', Uint8Array.of(i)],
          [`race/${i}`, new Uint8Array(0)],
        ])
        .then(
          () => true,
          (e) => !refused(e),
        );
    const won = (await Promise.all([at(0), at(1), at(2)])).flatMap((ok, i) => (ok ? [i] : []));
    const [held] = await engine.read(['race']);
    const rest = await engine.range('race/');
    if (won.length !== 1 || held?.[0] !== won[0] || rest.length !== 1)
      fail('of writes made at once to one key, one lands', { won, rest: rest.length });
  }
  // More entries than one statement takes, and a value past a megabyte.
  const engine = await open();
  const many = Array.from({ length: 1500 }, (_, i) => [`m/${i}`, Uint8Array.of(i & 255)] as const);
  await engine.write([...many, ['big', new Uint8Array(3 << 20).fill(7)]]);
  if ((await engine.range('m/')).length !== 1500) fail('a long write lands whole', many.length);
  if ((await engine.read(['big']))[0]?.length !== 3 << 20) fail('a large value is kept', 3 << 20);
}

/**
 * Runs on an empty remote: a tile comes back as it was put, putting it again changes nothing, and a
 * list names every one.
 */
export async function remoteLaws(remote: Remote, options: LawOptions = {}): Promise<void> {
  const seed = options.seed ?? 1;
  const r = mulberry32(seed);
  const fail = failWith('remote', seed);
  const tiles = [0, 1, 300, 70_000].map((n) =>
    Uint8Array.from({ length: n }, () => gen.int(0, 255)(r)),
  );
  if ((await remote.get(remote.nameOf(tileId(Uint8Array.of(9))))) !== null)
    fail('what was never put is null', null);
  for (const bytes of [...tiles, ...tiles]) await remote.put(tileId(bytes), bytes);
  const names = tiles.map((b) => remote.nameOf(tileId(b)));
  const list = await remote.list();
  if (JSON.stringify([...list].sort()) !== JSON.stringify([...names].sort()))
    fail('a list names each tile once', list);
  if (remote.since) {
    const { names: all, upTo, whole } = await remote.since(null);
    if (!whole || JSON.stringify([...all].sort()) !== JSON.stringify([...names].sort()))
      fail('from no point, everything has come since', all);
    const later = Uint8Array.of(7, 7);
    await remote.put(tileId(later), later);
    const next = await remote.since(upTo);
    if (!next.names.includes(remote.nameOf(tileId(later))))
      fail('what is put after a point is named', next.names);
  }
  for (const [i, bytes] of tiles.entries()) {
    const got = await remote.get(names[i] as string);
    if (plain([['', got ?? new Uint8Array(0)]]) !== plain([['', bytes]]) || !got)
      fail('a tile comes back as it was put', names[i]);
  }
}

/**
 * Runs on fresh graphs from `open`: over random links, with rings, links to records not held and links
 * said twice, every question gets the answer that `memoryGraph` gives, after every tile and also when
 * two tiles are taken at once.
 */
export async function graphLaws(
  open: () => Promise<Graph>,
  options: LawOptions = {},
): Promise<void> {
  const seed = options.seed ?? 1;
  const r = mulberry32(seed);
  const fail = failWith('graph', seed);
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', '"', '\0', "o'c; $x", 'नमस्ते', ' ', 'A'];
  const roles = ['x', 'y', 'made-from', '"z'];
  for (let run = 0; run < (options.runs ?? 20); run++) {
    const [graph, plain] = [await open(), memoryGraph()];
    const linksOf = new Map(
      ids.map((id) => [
        id,
        Array.from({ length: gen.int(0, 2)(r) }, (): GraphLink => ({
          from: id,
          role: gen.pick(roles)(r),
          to: gen.pick([...ids, 'not held'])(r),
        })),
      ]),
    );
    const tiles = Array.from({ length: gen.int(1, 4)(r) }, (_, i) => {
      const from = ids.filter(() => r() < 0.4);
      const links = from.flatMap((id) => linksOf.get(id) ?? []);
      return [`tile ${i}`, from.map((id) => ({ id, kind: 'k@1' })), links] as const;
    });
    const [first, ...rest] = tiles;
    if (first) for (const g of [graph, plain, graph]) await g.take(...first);
    for (const g of [graph, plain]) await Promise.all(rest.map((t) => g.take(...t)));
    const names = async (g: Graph) => JSON.stringify([...(await g.taken())].sort());
    if ((await names(graph)) !== (await names(plain))) fail('a tile taken is named', tiles);
    for (let i = 0; i < 6; i++) {
      const some = ids.filter(() => r() < 0.2);
      const q = {
        ids: i === 0 ? [] : some,
        way: gen.pick(['out', 'in'] as const)(r),
        ...(r() < 0.6 && { roles: roles.filter(() => r() < 0.5) }),
      };
      const got = JSON.stringify([
        inOrder(await graph.links(q)),
        [...(await graph.reach(q))].sort(),
      ]);
      const want = JSON.stringify([await plain.links(q), await plain.reach(q)]);
      if (got !== want) fail('links and reach', { q, tiles, got, want });
    }
  }
}

/** For a test whose subject is not what its records hold: takes any content as it comes. An app reads its own with a schema. */
export const anything = (_concept: string, content: Content): Content => content;
