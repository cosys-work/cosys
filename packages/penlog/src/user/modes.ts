/**
 * Reading what tables read badly: JSON and versions. Arrays, vectors and time series are beside this.
 * Each keeps the line SQL keeps.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { cluesOf } from '../kernel/filter.ts';
import type { Part, Readable } from '../kernel/log.ts';
import { lostOf, settled, type AsHeld, type Settled } from './answer.ts';
import { proposed } from '../kernel/lookup.ts';
import { endedIn } from './ended.ts';
import { leaves, matches, type Json } from './json.ts';
import { cutOf, existing, only } from './table.ts';

// JSON.

/** The records of a concept whose body holds the pattern. */
export async function containing(
  log: Readable,
  concept: string,
  pattern: Json,
): Promise<Settled<Rec[]>> {
  const plain = leaves(pattern, '', []).filter(([path]) => path !== '');
  const ranges = Object.fromEntries(
    plain.flatMap(([path, v]) => (typeof v === 'number' ? [[path, [v, v]] as const] : [])),
  );
  const clues = cluesOf(pattern);
  const parts = await log.parts([concept], ranges, clues);
  const test = matches(pattern);
  const out: Rec[] = [];
  for (const part of parts)
    for (const at of proposed(part, clues, null))
      if (test(part.tile, at)) out.push(part.tile.record(at));
  return settled(out, parts);
}

// Versions.

/** Whose versions to read, of which concept, and as of when. */
export interface VersionQuery {
  readonly concept: string;
  readonly entity: string;
  /** Only records stamped at or before this. */
  readonly asOf?: number;
}

const readable = async (log: Readable, q: VersionQuery): Promise<Rec[]> => {
  const found = await log.scan({ concepts: [q.concept], entities: [q.entity] });
  return found
    .filter((r) => q.asOf === undefined || r.stamp <= q.asOf)
    .sort((a, b) => a.stamp - b.stamp || (a.id < b.id ? -1 : 1));
};

/** These records, of those that are held and stamped by then. */
const byIds = async (log: Readable, ids: readonly string[], asOf?: number): Promise<Part[]> =>
  (await log.partsOf([...new Set(ids)])).map((p) =>
    only(p, (at) => asOf === undefined || (p.tile.stamps[at] as number) <= asOf),
  );

/** Every version of an entity, oldest first. A redacted one is no longer known to be the entity's. */
export const versions = async (log: Readable, q: VersionQuery): Promise<Settled<Rec[]>> => ({
  standing: 'settled',
  value: await readable(log, q),
  ...(await lostOf(log, q.concept)),
});

/**
 * The versions that nothing held here supersedes or ends. More than one means two were written apart, and nobody
 * has chosen. A record that supersedes one of them may still arrive. What a redacted record superseded
 * stays superseded: a redaction does not bring an old version back. Neither does ending the version after it.
 */
export async function heads(log: Readable, q: VersionQuery): Promise<AsHeld<Rec[]>> {
  const all = await readable(log, q);
  const later = (await log.scan({ targets: all.map((r) => r.id) })).filter(
    (r) => q.asOf === undefined || r.stamp <= q.asOf,
  );
  const old = new Set(
    later.flatMap((r) => r.refs.filter((x) => x.role === 'supersedes').map((x) => x.target)),
  );
  const answered = later
    .filter((r) => r.refs.some((x) => x.role === 'retracts'))
    .flatMap((r) => r.refs.filter((x) => x.role === 'answers').map((x) => x.target));
  const parts = await byIds(log, [...[...all, ...later].map((r) => r.id), ...answered], q.asOf);
  const ended = endedIn(parts);
  return {
    standing: 'as-held',
    value: all.filter((r) => !old.has(r.id) && !ended.has(r.id)),
    cut: cutOf(parts.map(existing)),
    ...(await lostOf(log, q.concept)),
  };
}
