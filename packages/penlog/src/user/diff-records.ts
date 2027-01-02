/**
 * The records of a kind whose new versions hold only what changed. A version is written whole, or as a diff of the
 * one it replaces, whichever is worth it, and is read whole either way.
 *
 * A diff cannot be read without the version it was made of. So a chain of them is kept short, and when that version is redacted or moved the
 * log writes what the next one read as, so that it and those after it stay readable.
 *
 * @module
 */

import { PenError, type Archetype, type Rec } from '@cosys/meta';

import { contentBytes } from '../kernel/content.ts';
import type { DraftOf, Kind, RecOf } from '../kernel/kinds.ts';
import type { SealedLog } from '../kernel/sealed.ts';
import type { Whole } from '../kernel/wholes.ts';
import { SUPERSEDES, type Settled } from './answer.ts';
import { changesIn, diffOf, isDiff, normalBody } from '../kernel/diff.ts';
import { framesOf, type Frames } from './frames.ts';
import { versions } from './modes.ts';
import { newestOf } from './newest.ts';
import type { Latest } from './records.ts';

/** A version that is held and cannot be made whole here, and why. */
export interface Unmade {
  readonly id: string;
  readonly why: string;
}
/** The versions that could not be made whole, such as one whose base has not come or was redacted. */
export interface Without {
  readonly without: readonly Unmade[];
}

/** When a new version is written whole. */
export interface DiffOptions {
  /** The most diffs that a read follows to a whole version. 32 when left out. */
  readonly longest?: number;
}
const LONGEST = 32;

const DESCRIBED = { type: 'object', required: ['@diff'], additionalProperties: false } as const;

/**
 * The same kind, whose records may also be diffs. Open the log with it (`kindsOf`) and give it to `diffRecords`. A program that
 * knows the kind without this refuses its diffs, and so `changedKinds` tells it as another schema: begin the next version of the name.
 *
 * The door can hold a diff to its form alone, since the version it was made of may come later. Whoever reads it holds the whole body to the
 * kind's schema.
 */
export function withDiffs<In, Out, A extends Archetype | undefined>(
  kind: Kind<In, Out, A>,
): Kind<In, Out, A> {
  if (kind.archetype && kind.archetype._tag !== 'versioned')
    throw new PenError(`${kind.concept} has no versions, so nothing says what a diff is of`);
  if (kind.delete) throw new PenError(`${kind.concept} has records that end others`);
  // A mark that a model obeys could be put together from two halves that the door let in one by one.
  if (kind.agentic) throw new PenError(`${kind.concept} has its text cleaned at the door, whole`);
  const read = (body: unknown): Out => {
    if (!isDiff(body)) return kind.read(body);
    changesIn(body);
    return body as unknown as Out;
  };
  return {
    ...kind,
    read,
    diffs: kind,
    get described() {
      const { schema, ...rest } = kind.described;
      return { ...rest, schema: { anyOf: [schema, DESCRIBED] } };
    },
  };
}

/** The records of a kind, written small and read whole. `diffRecords` makes it. */
export interface DiffRecords<In, Out> {
  /** Saves the first version of an entity, whole. */
  add(d: DraftOf<In>): Promise<string>;
  /** Saves a version in place of the latest and of any written apart from it: what changed, or all of it. */
  replace(d: DraftOf<In>): Promise<string>;
  /** The latest version, whole, as `records` gives it. */
  latest(entity: string): Promise<Latest<Out> & Without>;
  /** Every version of an entity, whole, oldest first. What did not change is one object in all of them, and is frozen. */
  history(entity: string): Promise<Settled<RecOf<Out>[]> & Without>;
  /**
   * A list of numbers at a path of the body, over all versions of an entity, as tensors: each leaf once, and which leaves each
   * version has. No version is put together for it. A leaf has 64 numbers when left out.
   */
  frames(entity: string, path: string, leaf?: number): Promise<Settled<Frames> & Without>;
}

/** The records of a kind that `withDiffs` gave, in a log that was opened with it. */
export function diffRecords<In, Out, A extends Archetype | undefined>(
  log: SealedLog,
  kind: Kind<In, Out, A>,
  options: DiffOptions = {},
): DiffRecords<In, Out> {
  const { concept, diffs: own } = kind;
  if (!own) throw new PenError(`${concept} takes no diffs: give the kind that withDiffs() makes`);
  const longest = options.longest ?? LONGEST;
  // As they were written, since here it matters which are diffs and which cannot be made whole.
  const { written } = log;
  const { wholes } = written;
  if (!wholes.takes(concept))
    throw new PenError(`open the log with kindsOf() of ${concept} as withDiffs() made it`);
  const newest = newestOf(written);
  const madeWhole = async (
    found: readonly Rec[],
  ): Promise<{ value: RecOf<Out>[]; whole: Whole[]; without: Unmade[] }> => {
    const all = await wholes.of(found);
    const out = { value: [] as RecOf<Out>[], whole: [] as Whole[], without: [] as Unmade[] };
    for (const r of found) {
      const made = all.get(r.id);
      if (!made || 'why' in made) out.without.push({ id: r.id, why: made?.why ?? '' });
      else {
        out.value.push({ ...r, body: made.body as unknown as Out });
        out.whole.push(made);
      }
    }
    return out;
  };
  const append = async (d: DraftOf<unknown>): Promise<string> =>
    (await log.append([kind.draft(d as DraftOf<In>)]))[0] as string;
  const checked = (body: unknown): unknown => {
    if (isDiff(body)) throw new PenError('give the whole body: what changed is worked out here');
    return normalBody(own.read(body));
  };

  return {
    add: async (d) => append({ ...d, body: checked(d.body) }),
    replace: async (d) => {
      const body = checked(d.body);
      if (d.refs?.some((x) => x.role === SUPERSEDES))
        throw new PenError('replace() names the versions that this one takes the place of');
      // Highest stamp first, as `latest` shows them, and the diff is of the one it shows.
      const old = [...(await newest.of(concept, d.entity)).value].reverse();
      const refs = [...(d.refs ?? []), ...old.map((r) => ({ role: SUPERSEDES, target: r.id }))];
      const [first] = old;
      const base = first && (await wholes.of([first])).get(first.id);
      if (base && 'body' in base && base.chain.length <= longest) {
        const diff = diffOf(base.body, body);
        const size = (x: unknown): number => contentBytes(d.entity, x).length;
        const [whole, small] = [size(body), diff ? size(diff) : Infinity];
        // A diff makes its record lean on others, so it has to save half. All of a chain together is no larger than
        // the body, so a read never opens more than twice what it gives.
        if (small * 2 <= whole && base.bytes + small <= whole)
          return append({ ...d, body: diff, refs });
      }
      return append({ ...d, body, refs });
    },
    latest: async (entity) => {
      for (;;) {
        const [point, { era }] = [await log.point(), log];
        const { value: found, redacted, moved } = await newest.of(concept, entity);
        const { value: all, without } = await madeWhole([...found].reverse());
        if ((await log.point()) !== point || log.era !== era) continue;
        const [value = null, ...others] = all;
        return { standing: 'as-held', value, others, redacted, moved, point, without };
      }
    },
    history: async (entity) => {
      const found = await versions(written, { concept, entity });
      const { value, without } = await madeWhole(found.value);
      return { ...found, value, without };
    },
    frames: async (entity, path, leaf) => {
      const found = await versions(written, { concept, entity });
      const { frames, without } = await framesOf(found.value, path, leaf, wholes);
      return { ...found, value: frames, without };
    },
  };
}
