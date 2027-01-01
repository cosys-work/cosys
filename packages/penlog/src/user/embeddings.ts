/**
 * Search by meaning. An embedding is a record of its own that points at the record it was made from, so
 * it is shared, sealed, redacted and searched as any other. The model is the caller's.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { MADE_FROM, type Part, type Readable } from '../kernel/log.ts';
import type { Shapes, Tile } from '../kernel/tile.ts';
import {
  amongNow,
  asHeld,
  rowsIn,
  standing,
  superseded,
  without,
  type Among,
  type AnyVersion,
  type AsHeld,
  type Current,
  type Now,
  type Settled,
} from './answer.ts';
import { searchFar, type Label, type Want } from './far.ts';
import { only, type RowsOf } from './table.ts';
import {
  allWithin,
  checked,
  nearestOf,
  type Hit,
  type Metric,
  type Quick,
  type VectorQuery,
} from './vectors.ts';

/** The concept of a record that holds the vector of a text in another record. */
export const EMBEDDING = 'embedding@1';

/** A model, run here or behind a service. What it is given leaves the log, so choose where it runs. */
export interface Embedder {
  /** Names the model and its version. Vectors of two models are never compared. */
  readonly model: string;
  /** How many numbers a vector has. */
  readonly size: number;
  /** `cosine` when absent. */
  readonly metric?: Metric;
  /** One vector for each text. Some models treat a question and a text to be found differently. */
  embed(texts: readonly string[], use: 'record' | 'query'): Promise<readonly ArrayLike<number>[]>;
}

/** The shape that gives this model's vectors a packed column. Spread it into the log's `shapes`. */
export const embeddingShapes = ({ size }: Pick<Embedder, 'size'>): Shapes => ({
  [EMBEDDING]: { v: { cells: 'f32', size } },
});

/** Texts sent to the model in one call. */
const AT_ONCE = 64;

async function embedAll(
  { embed, size, model }: Embedder,
  texts: readonly string[],
  use: 'record' | 'query',
): Promise<ArrayLike<number>[]> {
  const out: ArrayLike<number>[] = [];
  for (let i = 0; i < texts.length; i += AT_ONCE) {
    const some = texts.slice(i, i + AT_ONCE);
    const got = await embed(some, use);
    if (got.length !== some.length)
      throw new Error(`${model} gave ${got.length} vectors for ${some.length} texts`);
    for (const v of got) {
      if (v.length !== size)
        throw new Error(`${model} gave ${v.length} numbers, and ${size} were expected`);
      checked(v);
      out.push(v);
    }
  }
  return out;
}

/** An embedding still to be added: with an id and an author in a `Log`, as it is in a `SealedLog`. */
export type EmbeddingDraft = Omit<Rec, 'id' | 'author'>;

/**
 * Embeddings for the records of a concept that have none from this model yet. Add them to the log, and
 * call again until it gives none. Made twice, on two devices, they do no harm.
 */
export async function embeddingsFor(
  log: Readable,
  q: {
    readonly embedder: Embedder;
    readonly concept: string;
    /** What to embed of a record: one text, several for a long one, or `null` for nothing. */
    readonly textOf: (r: Rec) => string | readonly string[] | null;
    /** Records to take at most. 256 when absent. */
    readonly most?: number;
  },
): Promise<EmbeddingDraft[]> {
  const { embedder, concept } = q;
  const done = new Set<string>();
  for (const [tile, at] of rowsIn(await madeBy(log, embedder, concept)))
    done.add(sourceAt(tile, at));
  const waiting: { r: Rec; part: number; text: string }[] = [];
  let taken = 0;
  for (const [tile, at] of rowsIn(await log.parts([concept]))) {
    if (done.has(tile.ids[at] as string)) continue;
    const r = tile.record(at);
    const text = q.textOf(r);
    const texts = (typeof text === 'string' ? [text] : (text ?? [])).filter((t) => t.trim() !== '');
    if (texts.length === 0) continue;
    if (taken++ >= (q.most ?? 256)) break;
    texts.forEach((t, part) => waiting.push({ r, part, text: t }));
  }
  const vectors = await embedAll(
    embedder,
    waiting.map((w) => w.text),
    'record',
  );
  return waiting.map(({ r, part }, i) => ({
    concept: EMBEDDING,
    // The source's, so that a search by time or by entity is a search of the sources.
    stamp: r.stamp,
    entity: r.entity,
    refs: [{ role: MADE_FROM, target: r.id }],
    body: {
      model: embedder.model,
      of: concept,
      part,
      v: Array.from(vectors[i] as ArrayLike<number>),
    },
  }));
}

/**
 * What to look for by meaning, and among which records. Only records that were embedded with the same model
 * can be found.
 */
export interface SearchQuery extends Omit<Among, 'to'>, Current {
  readonly embedder: Embedder;
  /** The concept of the records to find. */
  readonly concept: string;
  /** What to look for: a text, or a vector of the same model. */
  readonly like: string | ArrayLike<number>;
  /** Stamps up to and with this. */
  readonly until?: number;
}

/** A record found by meaning, with how far its text was from what was looked for. */
export interface Found extends Hit {
  /** The record found, not its embedding. */
  readonly id: string;
  /** Which of the record's texts was near. */
  readonly part: number;
}

const makers = new WeakMap<Tile, string[]>();
/** The embeddings of a concept's records by one model. A tile is looked through for both once. */
async function madeBy(log: Readable, { model }: Embedder, concept: string): Promise<Part[]> {
  const wanted = JSON.stringify([model, concept]);
  return (await log.parts([EMBEDDING])).map((p) => {
    const { tile } = p;
    let all = makers.get(tile);
    if (!all) {
      all = Array.from({ length: tile.count }, (_, at) =>
        JSON.stringify([tile.value('model', at), tile.value('of', at)]),
      );
      makers.set(tile, all);
    }
    const by = all;
    return { ...p, rows: p.rows.filter((at) => by[at] === wanted) };
  });
}

const sources = new WeakMap<Tile, string[]>();
/** The record that a row was made from, or an empty text. */
function sourceAt(tile: Tile, at: number): string {
  let all = sources.get(tile);
  if (!all) {
    all = Array.from({ length: tile.count }, (_, i) => {
      const from = tile.refs(i).filter((x) => x.role === MADE_FROM);
      return from.length === 1 ? (from[0]?.target as string) : '';
    });
    sources.set(tile, all);
  }
  return all[at] as string;
}

/** Whose embedding a row is: by which model, of which concept, which part of it and of which record. */
const LABEL: Label = {
  name: 'embedding',
  of: (tile, at) =>
    [
      JSON.stringify([tile.value('model', at), tile.value('of', at)]),
      tile.value('part', at),
      sourceAt(tile, at),
    ].join('\n'),
};

/** The nearest embeddings, or all within a distance, among those of records that can be read here and pass the filters. */
async function look(
  log: Readable,
  { embedder, concept, like: _, until, ...filters }: SearchQuery,
  to: VectorQuery,
  want: Want,
): Promise<{ near: Found[]; read: RowsOf[] }> {
  const from = await amongNow(log, concept, {
    ...filters,
    ...(until !== undefined && { to: until }),
  });
  const held = new Set<string>();
  for (const [tile, at] of rowsIn(from)) held.add(tile.ids[at] as string);
  // An embedding can be corrected too, for one, when it was made from the wrong text.
  const { current, asOf } = filters;
  const now = { ...(current && { current }), ...(asOf !== undefined && { asOf }) };
  const by = `${JSON.stringify([embedder.model, concept])}\n`;
  const far = await searchFar(log, { ...to, ...now }, want, LABEL, (label) => {
    return label.startsWith(by) && held.has(label.slice(label.lastIndexOf('\n') + 1));
  });
  if (far) {
    const near = far.found.map(({ distance, label }) => {
      const [, part, id] = label.split('\n') as [string, string, string];
      return { id, distance, part: Number(part) };
    });
    return { near, read: [...from, ...far.parts] };
  }
  let made = await madeBy(log, embedder, concept);
  if (asOf !== undefined)
    made = made.map((p) => only(p, (at) => (p.tile.stamps[at] as number) <= asOf));
  if (current) made = without(made, await superseded(log, EMBEDDING, asOf));
  const parts = made.map((p) => ({
    ...p,
    rows: p.rows.filter((at) => held.has(sourceAt(p.tile, at))),
  }));
  const near =
    'distance' in want
      ? allWithin(parts, to, want.distance)
      : nearestOf(parts, to, want.k, want.measure);
  return { near: near.map(found), read: [...from, ...parts] };
}

async function vectorOf(q: SearchQuery): Promise<VectorQuery> {
  const to =
    typeof q.like === 'string'
      ? ((await embedAll(q.embedder, [q.like], 'query'))[0] as ArrayLike<number>)
      : q.like;
  if (to.length !== q.embedder.size)
    throw new Error(`a vector of ${q.embedder.model} has ${q.embedder.size} numbers`);
  checked(to);
  return { concept: EMBEDDING, path: 'v', to, metric: q.embedder.metric ?? 'cosine' };
}

const found = (c: ReturnType<typeof nearestOf>[number]): Found => ({
  id: sourceAt(c.tile, c.at),
  distance: c.distance,
  part: c.tile.value('part', c.at) as number,
});

/** The `k` records most like it. A nearer one may still arrive. */
export async function similar(
  log: Readable,
  q: SearchQuery & Quick & { readonly k: number },
): Promise<AsHeld<Found[]>> {
  const to = await vectorOf(q);
  // A record with several texts can take several places, so more are asked for until `k` records are named.
  for (let most = q.k; ; most *= 4) {
    const { near, read } = await look(log, q, to, {
      k: most,
      ...(q.measure !== undefined && { measure: q.measure }),
    });
    const best = new Map<string, Found>();
    for (const x of near) if (!best.has(x.id)) best.set(x.id, x);
    if (best.size >= q.k || near.length < most)
      return asHeld([...best.values()].slice(0, q.k), read);
  }
}

/** A search by meaning for everything at most `distance` away, in the measure of the embedder. */
export interface AlikeQuery extends SearchQuery {
  readonly distance: number;
}

/**
 * Every text at most this far away, nearest first. A later record adds to them and takes none back,
 * unless only the current ones are asked for.
 */
export function alike(log: Readable, q: AlikeQuery & Now): Promise<AsHeld<Found[]>>;
export function alike(log: Readable, q: AlikeQuery & AnyVersion): Promise<Settled<Found[]>>;
export function alike(log: Readable, q: AlikeQuery): Promise<Settled<Found[]> | AsHeld<Found[]>>;
export async function alike(
  log: Readable,
  q: AlikeQuery,
): Promise<Settled<Found[]> | AsHeld<Found[]>> {
  const to = await vectorOf(q);
  const { near, read } = await look(log, q, to, { distance: q.distance });
  return standing(q, near, read);
}
