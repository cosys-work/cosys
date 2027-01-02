/**
 * The records of one kind, written and read with the types of its schema: what a screen needs, by the names people expect.
 *
 * @module
 */

import { PenError, type Archetype, type Rec } from '@cosys/meta';

import type { Merged } from '../kernel/archetypes.ts';
import type { DraftOf, Kind, RecOf } from '../kernel/kinds.ts';
import type { Lost, Part } from '../kernel/log.ts';
import type { SealedLog } from '../kernel/sealed.ts';
import { among, rowsIn, settled, type Among, type Settled } from './answer.ts';
import { versions } from './modes.ts';
import { newestOf } from './newest.ts';

/** The latest of an entity, and the point of the log that it was read at. */
export interface Latest<Out> extends Lost {
  /** A later record may change it. */
  readonly standing: 'as-held';
  readonly value: RecOf<Out> | null;
  /**
   * Others that nothing replaced either. They were written apart, on two devices for one, and nobody has chosen. `value`
   * is the one with the highest stamp, and of those the last by id, so every device shows the same.
   */
  readonly others: readonly RecOf<Out>[];
  readonly point: string | null;
}

/** What the records of an entity come to, by the archetype of their kind. */
export interface Value<Out, A> extends Lost {
  /** A later record may change it. */
  readonly standing: 'as-held';
  /**
   * `null` when nothing can be read here. What was redacted or moved is not in it, and is named beside it for the whole kind, since whom it
   * was about can no longer be read.
   */
  readonly value: Merged<Out, A> | null;
  /** Of a kind with versions: the others that nothing replaced, as `latest` gives them. */
  readonly others: readonly RecOf<Out>[];
  readonly point: string | null;
}

/** What changed since a point, by entity. */
export interface LatestSince<Out> {
  /** The point to ask with next. */
  readonly point: string | null;
  /** The entities whose latest may have changed, each with the latest it has now. */
  readonly entities: ReadonlyMap<string, Latest<Out>>;
  /**
   * Records that came or changed and cannot be read here, so neither can whom they are about. Whoever shows one of them asks
   * again for the entity it was about.
   */
  readonly closed: readonly string[];
}

/** What a watcher is told: add `shown`, take away `hidden`, and it has all that can be read. */
export interface Seen<Out> {
  readonly shown: readonly RecOf<Out>[];
  /** Records that can no longer be read here, by id. */
  readonly hidden: readonly string[];
  /** The point of the log that this brings the watcher to. */
  readonly point: string | null;
}

/** The records of one kind, written and read with its types. `records` makes it. */
export interface Records<In, Out, A extends Archetype | undefined = Archetype | undefined> {
  /** Saves one, and gives its id. Give several to `addAll`, which saves them together or not at all. */
  add(d: DraftOf<In>): Promise<string>;
  addAll(ds: readonly DraftOf<In>[]): Promise<string[]>;
  /**
   * Saves one in place of the latest of its entity, and of any written apart from it. The old ones stay in `history`. A kind whose archetype
   * has no versions has none to replace, and refuses.
   */
  replace(d: DraftOf<In>): Promise<string>;
  /** All that can be read here, by stamp and then by id. What is closed is named beside them. */
  all(f?: Among): Promise<Settled<RecOf<Out>[]>>;
  /**
   * The latest of an entity now, or as this device had it at a point that `point` or `snapshot` of the log gave. What was
   * redacted or moved since is closed in the past as well.
   *
   * `asOf` is a stamp, and gives what was in force then by all that is held now, whenever it came. So a correction that was
   * written in time and came late counts, where `at` does not know it yet. The two are not asked together.
   */
  latest(
    entity: string,
    o?:
      | { readonly at?: string | null; readonly asOf?: undefined }
      | { readonly asOf: number; readonly at?: undefined },
  ): Promise<Latest<Out>>;
  /**
   * What the records of an entity come to, by the archetype of the kind: a sum, a union, the latest version, or each part of a product by its own. A
   * kind that says none refuses.
   *
   * It knows nothing of time, so of an `ephemeral` kind it gives the last, which may have ended. The first time it reads every record of
   * the entity, and after that only what was written since. An archetype with `numerical` or `categorical` in it, which keep every record, reads
   * them all each time. What it keeps for this stays in memory, and is never written or sent.
   */
  value(entity: string): Promise<Value<Out, A>>;
  /**
   * The entities whose latest may have changed since a point, and all of them for `null`. It reads what was written since, so a
   * list of latest records is brought up after a restart without a look at any history.
   */
  latestSince(point: string | null): Promise<LatestSince<Out>>;
  /** Every version of an entity, oldest first. */
  history(entity: string): Promise<Settled<RecOf<Out>[]>>;
  /**
   * Tells `next` what can be read now, and then what each save, pull, redaction and key changes. It is told one thing at
   * a time, and nothing when nothing changed. When reading fails, `failed` is told, and the next change tries
   * again. Gives a function that stops it.
   */
  watch(
    next: (seen: Seen<Out>) => void,
    o?: { readonly entity?: string; readonly failed?: (e: unknown) => void },
  ): () => void;
}

const inOrder = (a: Rec, b: Rec): number => a.stamp - b.stamp || (a.id < b.id ? -1 : 1);

/**
 * The records of a kind in a log that was opened with it (`kindsOf`). The door read each body with the kind's schema, so
 * none is checked again. A kind with `delete` is read through `@cosys/prismql`, which knows what was ended.
 */
export function records<In, Out, A extends Archetype | undefined = Archetype | undefined>(
  log: SealedLog,
  kind: Kind<In, Out, A>,
): Records<In, Out, A> {
  const { concept, archetype } = kind;
  if (kind.delete)
    throw new PenError(
      `${concept} has records that end others, which records() would show: read it with @cosys/prismql`,
    );
  if (kind.diffs)
    throw new PenError(`${concept} has records that hold only what changed: use diffRecords()`);
  const newest = newestOf(log);
  const typed = (found: readonly Rec[]) => [...found].sort(inOrder) as unknown as RecOf<Out>[];
  const opened = (parts: readonly Part[]): RecOf<Out>[] =>
    typed([...rowsIn(parts)].map(([tile, at]) => tile.record(at)));
  /** Reads again when the log moved on meanwhile, so that an answer is of one point. */
  const atOnePoint = async <T>(
    read: () => Promise<T>,
  ): Promise<{ readonly found: T; readonly point: string | null; readonly era: number }> => {
    for (;;) {
      const [point, { era }] = [await log.point(), log];
      const found = await read();
      if ((await log.point()) === point && log.era === era) return { found, point, era };
    }
  };
  const shown = (found: readonly Rec[], lost: Lost, point: string | null): Latest<Out> => {
    const all = typed(found).reverse();
    const { redacted, moved } = lost;
    const [value = null, ...others] = all;
    return { standing: 'as-held', value, others, redacted, moved, point };
  };
  const latest: Records<In, Out>['latest'] = async (entity, { at, asOf } = {}) => {
    if (at !== undefined && asOf !== undefined)
      throw new PenError('latest() takes a point (at) or a stamp (asOf), and not both');
    if (at !== undefined) {
      const then = await newest.asOf(concept, entity, at);
      return shown(then.value, then, at);
    }
    const { found, point } = await atOnePoint(() =>
      asOf === undefined ? newest.of(concept, entity) : newest.stamped(concept, entity, asOf),
    );
    return shown(found.value, found, point);
  };
  const addAll = (ds: readonly DraftOf<In>[]): Promise<string[]> => log.append(ds.map(kind.draft));
  const add = async (d: DraftOf<In>): Promise<string> => (await addAll([d]))[0] as string;

  return {
    add,
    addAll,
    latest,
    latestSince: async (after) => {
      const { point, entities, closed, lost } = await newest.since(concept, after);
      const now = [...entities].map(([entity, all]) => [entity, shown(all, lost, point)] as const);
      return { point, entities: new Map(now), closed };
    },
    value: async (entity) => {
      if (!archetype)
        throw new PenError(
          `${concept} does not say how its records merge: give its kind an archetype`,
        );
      if (archetype._tag === 'versioned') {
        const { value, ...rest } = await latest(entity);
        return { ...rest, value: (value?.body ?? null) as Merged<Out, A> | null };
      }
      const { value, ...rest } = await newest.merged(concept, entity, archetype);
      return { ...rest, standing: 'as-held', value: value as Merged<Out, A> | null, others: [] };
    },
    replace: async (d) => {
      if (archetype && archetype._tag !== 'versioned')
        throw new PenError(
          `${concept} has no versions, so there is none to replace: add a record, or give its kind the archetype versioned`,
        );
      const { value } = await newest.of(concept, d.entity);
      const old = value.map((r) => ({ role: 'supersedes', target: r.id }));
      return add({ ...d, refs: [...(d.refs ?? []), ...old] });
    },
    all: async (f = {}) => {
      const parts = await among(log, concept, f);
      return settled(opened(parts), parts);
    },
    history: async (entity) => {
      const found = await versions(log, { concept, entity });
      return { ...found, value: typed(found.value) };
    },
    watch: (next, o = {}) => {
      const shown = new Set<string>();
      const tiles = new Set<string>();
      let era: number | null = null;
      let stopped = false;
      let asked = 0;
      let last = Promise.resolve();
      const only = (found: RecOf<Out>[]) =>
        o.entity === undefined ? found : found.filter((r) => r.entity === o.entity);
      const step = async (first: boolean): Promise<void> => {
        const came: string[] = [];
        const {
          found,
          point,
          era: now,
        } = await atOnePoint(async () => {
          came.length = 0;
          // What could be read has changed, so everything is looked at again.
          if (log.era !== era) return opened(await log.parts([concept]));
          const ids: string[] = [];
          for await (const { tile, rows } of log.unread(tiles, [concept])) {
            came.push(tile.id);
            for (const at of rows)
              if (!shown.has(tile.ids[at] as string)) ids.push(tile.ids[at] as string);
          }
          return ids.length > 0 ? opened(await log.partsOf(ids)) : [];
        });
        if (stopped) return;
        const all = only(found);
        const fresh = all.filter((r) => !shown.has(r.id));
        const held = new Set(all.map((r) => r.id));
        const hidden = now === era ? [] : [...shown].filter((id) => !held.has(id)).sort();
        for (const id of hidden) shown.delete(id);
        for (const r of fresh) shown.add(r.id);
        for (const id of came) tiles.add(id);
        era = now;
        if (first || fresh.length + hidden.length > 0) next({ shown: fresh, hidden, point });
      };
      const ask = (): void => {
        const mine = ++asked;
        last = last.then(async () => {
          // Several changes at once are told as one.
          if (stopped || (mine !== asked && mine !== 1)) return;
          try {
            await step(era === null);
          } catch (e) {
            o.failed?.(e);
          }
        });
      };
      const stop = log.onChange(ask);
      ask();
      return () => {
        stopped = true;
        stop();
      };
    },
  };
}
