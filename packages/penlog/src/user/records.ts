/**
 * The records of one kind, written and read with the types of its schema: what a screen needs, by the names people expect.
 *
 * @module
 */

import { PenError, type Rec } from '@cosys/meta';

import type { DraftOf, Kind, RecOf } from '../kernel/kinds.ts';
import type { Part } from '../kernel/log.ts';
import type { SealedLog } from '../kernel/sealed.ts';
import { among, rowsIn, settled, type Among, type AsHeld, type Settled } from './answer.ts';
import { heads, versions } from './modes.ts';

/** The latest of an entity, and the point of the log that it was read at. */
export interface Latest<Out> extends AsHeld<RecOf<Out> | null> {
  /**
   * Others that nothing replaced either. They were written apart, on two devices for one, and nobody has chosen. `value`
   * is the one with the highest stamp, and of those the last by id, so every device shows the same.
   */
  readonly others: readonly RecOf<Out>[];
  readonly point: string | null;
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
export interface Records<In, Out> {
  /** Saves one, and gives its id. Give several to `addAll`, which saves them together or not at all. */
  add(d: DraftOf<In>): Promise<string>;
  addAll(ds: readonly DraftOf<In>[]): Promise<string[]>;
  /** Saves one in place of the latest of its entity, and of any written apart from it. The old ones stay in `history`. */
  replace(d: DraftOf<In>): Promise<string>;
  /** All that can be read here, by stamp and then by id. What is closed is named beside them. */
  all(f?: Among): Promise<Settled<RecOf<Out>[]>>;
  latest(entity: string): Promise<Latest<Out>>;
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
export function records<In, Out>(log: SealedLog, kind: Kind<In, Out>): Records<In, Out> {
  const { concept } = kind;
  if (kind.delete)
    throw new PenError(
      `${concept} has records that end others, which records() would show: read it with @cosys/prismql`,
    );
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
  const latest = async (entity: string): Promise<Latest<Out>> => {
    const { found, point } = await atOnePoint(() => heads(log, { concept, entity }));
    const all = typed(found.value).reverse();
    return { ...found, value: all[0] ?? null, others: all.slice(1), point };
  };
  const addAll = (ds: readonly DraftOf<In>[]): Promise<string[]> => log.append(ds.map(kind.draft));
  const add = async (d: DraftOf<In>): Promise<string> => (await addAll([d]))[0] as string;

  return {
    add,
    addAll,
    latest,
    replace: async (d) => {
      const { value } = await heads(log, { concept, entity: d.entity });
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
