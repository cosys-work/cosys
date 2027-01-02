/**
 * The latest versions of an entity, kept between reads. `heads` reads every version each time. This reads them the first
 * time an entity is asked for, and after that only what was written since, so it costs the same however long the history is.
 *
 * For the past it keeps each version's span too: the write that brought it, and the first that brought one in its place. Beside it
 * stands the span by stamp, which is when it was written and not when it came here.
 *
 * What an entity's records come to is kept too, where the archetype lets later records be merged into it. It is never written down
 * or sent: a device gives its records, and each works out the value.
 *
 * All of it goes when a key does.
 *
 * @module
 */

import type { Archetype, Rec } from '@cosys/meta';
import type { Store } from '@cosys/prismql';

import { carriesOn, inAnyOrder, mergedBy } from '../kernel/archetypes.ts';
import { Cache } from '../kernel/cache.ts';
import { closedRows, type Lost, type Part, type Readable } from '../kernel/log.ts';
import type { SealedLog, Written } from '../kernel/sealed.ts';
import { lostOf } from './answer.ts';
import { endedIn } from './ended.ts';
import { only } from './table.ts';

/** How many ids are kept, over all entities. The entities asked for longest ago go first. */
const KEPT = 50_000;
/** With more written since the last read than this, as after a first pull, what was kept is dropped and not brought up. */
const MOST_NEW = 2_000;

const targets = (r: Pick<Rec, 'refs'>, role: string): string[] =>
  r.refs.filter((x) => x.role === role).map((x) => x.target);
const nameOf = (concept: string, entity: string): string => JSON.stringify([concept, entity]);
const inOrder = (a: Rec, b: Rec): number => a.stamp - b.stamp || (a.id < b.id ? -1 : 1);

type From = Pick<Required<Store>, 'mark' | 'addedSince'>;
/** What `heads` gives, by stamp and then by id, without the name of all that it was read from. */
type Standing = { readonly value: readonly Rec[] } & Lost;

/**
 * When a version was among the latest: from the write `came` until the write `gone`, or still. By stamp it is from its own until
 * `until`, the least of those that replace it, so one that comes late can only make it smaller.
 */
interface Span {
  readonly came: number;
  readonly gone: number;
  readonly stamp: number;
  readonly until: number;
}

/** What the records of an entity come to so far, and the last of them in order. */
interface Running {
  readonly archetype: Archetype;
  readonly value: unknown;
  readonly last: Pick<Rec, 'stamp' | 'id'>;
}
const comesAfter = (a: Pick<Rec, 'stamp' | 'id'>, b: Pick<Rec, 'stamp' | 'id'>): boolean =>
  a.stamp > b.stamp || (a.stamp === b.stamp && a.id > b.id);
/** About how much a value holds: the items of its lists, and its fields. */
const sizeOf = (x: unknown): number =>
  Array.isArray(x)
    ? x.length + 1
    : typeof x === 'object' && x !== null
      ? Object.values(x).reduce((n: number, v) => n + sizeOf(v), 1)
      : 1;
/** Its own copy, so that whoever is given a value can change it and not the one that is kept. */
const copied = (x: unknown): unknown =>
  Array.isArray(x)
    ? x.map(copied)
    : typeof x === 'object' && x !== null
      ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, copied(v)]))
      : x;

/** A sealed log, or the same with its versions as they were written. */
type Reads = SealedLog | Written;

/** What was stamped by then, of what is held now. */
const stampedBy = (log: Pick<Readable, 'scan' | 'partsOf'>, stamp: number): Looks => ({
  scan: async (asked) => (await log.scan(asked)).filter((r) => r.stamp <= stamp),
  partsOf: async (ids) =>
    (await log.partsOf(ids)).map((p) => only(p, (at) => (p.tile.stamps[at] as number) <= stamp)),
});
type Looks = Pick<Readable, 'scan' | 'partsOf'>;

/** What changed since a point. */
export interface Since {
  /** The point to ask with next. */
  readonly point: string | null;
  /** The entities whose latest may have changed, each with the latest it has now. */
  readonly entities: ReadonlyMap<string, readonly Rec[]>;
  /** Records of the concept that came or changed and cannot be read here. */
  readonly closed: readonly string[];
  readonly lost: Lost;
}

/** The latest versions in one log. */
export class Newest {
  /** For each entity, the versions that nothing held here replaces and that end no other. Some may be ended themselves. */
  private readonly kept = new Cache<Set<string>>(KEPT);
  /** For each entity whose past somebody asked for, all its versions that end no other. */
  private readonly spans = new Cache<Map<string, Span>>(KEPT);
  /** For each entity that `merged` was asked for, what its records come to. */
  private readonly values = new Cache<Running>(KEPT);
  private readonly lost = new Map<string, Lost>();
  /** What these were brought up to. */
  private at: string | null = null;
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly log: Reads,
    private readonly from: From,
  ) {
    log.onLost(() => this.forget());
  }

  private forget(): void {
    this.kept.drop(() => true);
    this.spans.drop(() => true);
    this.values.drop(() => true);
    this.lost.clear();
    this.at = null;
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.last.then(work);
    this.last = mine.catch(() => undefined);
    return mine;
  }

  /** The latest of an entity as of now. */
  of(concept: string, entity: string): Promise<Standing> {
    return this.inTurn(() =>
      this.atOneMark(async () => ({
        value: (await this.latest(concept, [entity])).get(entity) ?? [],
        ...(await this.lostNow(concept)),
      })),
    );
  }

  /**
   * What the records of an entity come to. The first time it reads them all, and after that only what was written since, where the archetype
   * allows it.
   */
  merged(
    concept: string,
    entity: string,
    archetype: Archetype,
  ): Promise<{ readonly value: unknown; readonly point: string | null } & Lost> {
    return this.inTurn(() =>
      this.atOneMark(async () => {
        const name = nameOf(concept, entity);
        const point = await this.log.point();
        const lost = await this.lostNow(concept);
        const kept = this.values.get(name);
        if (kept?.archetype === archetype) return { value: copied(kept.value), point, ...lost };
        const all = [...(await this.log.scan({ concepts: [concept], entities: [entity] }))];
        const last = all.sort(inOrder).at(-1);
        const value = mergedBy(
          archetype,
          all.map((r) => r.body),
        );
        if (!last || !carriesOn(archetype)) return { value, point, ...lost };
        this.values.set(name, { archetype, value, last }, sizeOf(value));
        return { value: copied(value), point, ...lost };
      }),
    );
  }

  /** Merges what came into what is kept. What cannot be merged in is let go of, and read whole when it is asked for. */
  private mergeIn(came: readonly Rec[]): void {
    const by = new Map<string, Rec[]>();
    for (const r of came) {
      const name = nameOf(r.concept, r.entity);
      if (!this.values.get(name)) continue;
      const some = by.get(name);
      if (some) some.push(r);
      else by.set(name, [r]);
    }
    for (const [name, some] of by) {
      const kept = this.values.get(name);
      if (!kept) continue;
      this.values.delete(name);
      const { archetype, last } = kept;
      const [first, latest] = [some.sort(inOrder)[0] as Rec, some.at(-1) as Rec];
      if (!inAnyOrder(archetype) && !comesAfter(first, last)) continue;
      try {
        const value = mergedBy(archetype, [kept.value, ...some.map((r) => r.body)]);
        const next = { archetype, value, last: comesAfter(latest, last) ? latest : last };
        this.values.set(name, next, sizeOf(value));
      } catch {
        // They cannot be merged, which the next to ask is told.
      }
    }
  }

  /** The latest of an entity as it was at a point, of the records that can be read now. */
  asOf(concept: string, entity: string, point: string | null): Promise<Standing> {
    return this.inTurn(async () => {
      const n = await this.log.numberAt(point);
      const past = await this.log.asOf(point);
      return this.atOneMark(async () => {
        const spans = await this.spansFor(concept, entity);
        const ids = [...spans].filter(([, x]) => x.came <= n && n < x.gone).map(([id]) => id);
        const { redacted, moved } = await this.lostNow(concept);
        const came = await this.log.cameAt([...redacted, ...moved]);
        const byThen = (all: readonly string[]) =>
          all.filter((id) => (came.get(id) ?? Infinity) <= n);
        return {
          value: await this.standing(ids, past),
          redacted: byThen(redacted),
          moved: byThen(moved),
        };
      });
    });
  }

  /** The latest of an entity as of a stamp, of the records that are held now. A late one may still change it. */
  stamped(concept: string, entity: string, stamp: number): Promise<Standing> {
    return this.inTurn(() =>
      this.atOneMark(async () => {
        const spans = await this.spansFor(concept, entity);
        const ids = [...spans].filter(([, x]) => x.stamp <= stamp && stamp < x.until);
        return {
          value: await this.standing(
            ids.map(([id]) => id),
            stampedBy(this.log, stamp),
          ),
          ...(await this.lostNow(concept)),
        };
      }),
    );
  }

  private async spansFor(concept: string, entity: string): Promise<ReadonlyMap<string, Span>> {
    const name = nameOf(concept, entity);
    let spans = this.spans.get(name);
    if (!spans) {
      const all = await this.log.scan({ concepts: [concept], entities: [entity] });
      spans = await this.spansOf(all);
      this.spans.set(name, spans, spans.size + 1);
    }
    return spans;
  }

  /** The entities of a concept whose latest may have changed since a point, or all of them for `null`. */
  since(concept: string, point: string | null): Promise<Since> {
    return this.inTurn(async () => {
      const n = await this.log.numberAt(point);
      return this.atOneMark(async () => {
        const upTo = await this.log.point();
        const parts = await (n === 0
          ? this.log.parts([concept])
          : this.log.partsOf(await this.log.touchedSince(n)));
        const entities = new Set<string>();
        const closed: string[] = [];
        // What was replaced or ended is looked at again, whoever did it.
        const under: string[] = [];
        const requests: string[] = [];
        for (const part of parts) {
          const { tile, rows } = part;
          const shut = closedRows(part.closed);
          const ours = tile.concept === concept;
          for (const at of [...rows, ...shut]) {
            const r = { refs: tile.refs(at) };
            under.push(...targets(r, 'supersedes'), ...targets(r, 'retracts'));
            if (targets(r, 'asks').length > 0) requests.push(tile.ids[at] as string);
          }
          if (!ours) continue;
          for (const at of rows) entities.add(tile.entities[at] as string);
          for (const at of shut) closed.push(tile.ids[at] as string);
        }
        if (requests.length > 0) {
          const asked = new Set(requests);
          for (const r of await this.log.scan({ targets: requests }))
            if (targets(r, 'answers').some((id) => asked.has(id)))
              under.push(...targets(r, 'retracts'));
        }
        for (const entity of entitiesIn(await this.log.partsOf([...new Set(under)]), concept))
          entities.add(entity);
        const found = await this.latest(concept, [...entities].sort());
        return {
          point: upTo,
          entities: found,
          closed: [...new Set(closed)].sort(),
          lost: await this.lostNow(concept),
        };
      });
    });
  }

  /** Reads again when something was written, or a key came or went, while this was read. */
  private async atOneMark<T>(read: () => Promise<T>): Promise<T> {
    for (;;) {
      const mark = String(await this.from.mark());
      if (mark !== this.at) await this.bringUp(mark);
      // What is kept while this reads may hold some of a write that comes meanwhile, which `bringUp` then takes in again.
      this.at = mark;
      const found = await read();
      if (String(await this.from.mark()) === mark) return found;
    }
  }

  private async lostNow(concept: string): Promise<Lost> {
    let lost = this.lost.get(concept);
    if (!lost) this.lost.set(concept, (lost = await lostOf(this.log, concept)));
    return lost;
  }

  /** The latest of each of these entities. */
  private async latest(
    concept: string,
    entities: readonly string[],
  ): Promise<Map<string, readonly Rec[]>> {
    const ids: string[] = [];
    const unknown: string[] = [];
    for (const entity of entities) {
      const kept = this.kept.get(nameOf(concept, entity));
      if (kept) ids.push(...kept);
      else unknown.push(entity);
    }
    if (unknown.length > 0) {
      const all = await this.log.scan({ concepts: [concept], entities: unknown });
      const fresh = await this.unreplaced(all);
      const by = new Map<string, Set<string>>(unknown.map((entity) => [entity, new Set()]));
      for (const r of all) if (fresh.has(r.id)) by.get(r.entity)?.add(r.id);
      for (const [entity, some] of by) this.kept.set(nameOf(concept, entity), some, some.size + 1);
      ids.push(...fresh);
    }
    const out = new Map<string, Rec[]>(entities.map((entity) => [entity, []]));
    for (const r of await this.standing(ids, this.log)) out.get(r.entity)?.push(r);
    return out;
  }

  /** The ids of these records that end nothing, and that no record held here replaces. */
  private async unreplaced(all: readonly Rec[]): Promise<Set<string>> {
    const some = all.filter((r) => targets(r, 'retracts').length === 0).map((r) => r.id);
    const by = some.length > 0 ? await this.log.scan({ targets: some }) : [];
    const old = new Set(by.flatMap((r) => targets(r, 'supersedes')));
    return new Set(some.filter((id) => !old.has(id)));
  }

  /** The spans of these records, but for those that end another. */
  private async spansOf(all: readonly Rec[]): Promise<Map<string, Span>> {
    const versions = all.filter((r) => targets(r, 'retracts').length === 0);
    const some = versions.map((r) => r.id);
    const by = some.length > 0 ? await this.log.scan({ targets: some }) : [];
    const came = await this.log.cameAt([...new Set([...some, ...by.map((r) => r.id)])]);
    const gone = new Map<string, number>();
    const until = new Map<string, number>();
    for (const r of by)
      for (const old of targets(r, 'supersedes')) {
        gone.set(old, Math.min(gone.get(old) ?? Infinity, came.get(r.id) ?? Infinity));
        until.set(old, Math.min(until.get(old) ?? Infinity, r.stamp));
      }
    return new Map(
      versions.map(({ id, stamp }) => [
        id,
        {
          ...{ came: came.get(id) ?? Infinity, gone: gone.get(id) ?? Infinity },
          ...{ stamp, until: until.get(id) ?? Infinity },
        },
      ]),
    );
  }

  /** Takes in what was written since the last read. */
  private async bringUp(mark: string): Promise<void> {
    const came = this.at === null ? null : await this.from.addedSince(this.at);
    if (!came || came.length > MOST_NEW) return this.forget();
    // Looked up again even when it came a moment ago: what replaces a record may have come first.
    const mine = came.filter((r) => this.kept.get(nameOf(r.concept, r.entity)));
    const fresh = await this.unreplaced(mine);
    const replaced = came.flatMap((r) => targets(r, 'supersedes'));
    const old = replaced.length > 0 ? await this.log.scan({ ids: [...new Set(replaced)] }) : [];
    const spanned = [...came, ...old].filter((r) => this.spans.get(nameOf(r.concept, r.entity)));
    const spans = spanned.length > 0 ? await this.spansOf(spanned) : null;
    // A key that went while this was read took everything with it, and it is read again.
    if (this.at === null) return;
    this.mergeIn(came);
    for (const r of old) this.kept.get(nameOf(r.concept, r.entity))?.delete(r.id);
    for (const r of mine)
      if (fresh.has(r.id)) this.kept.get(nameOf(r.concept, r.entity))?.add(r.id);
    for (const r of spanned) {
      const span = spans?.get(r.id);
      if (span) this.spans.get(nameOf(r.concept, r.entity))?.set(r.id, span);
    }
    this.at = mark;
  }

  /** These records, less those that were ended by what this log holds, or its past. */
  private async standing(ids: readonly string[], log: Looks): Promise<Rec[]> {
    if (ids.length === 0) return [];
    const enders = (await log.scan({ targets: ids })).filter(
      (r) => targets(r, 'retracts').length > 0,
    );
    const ended =
      enders.length === 0
        ? new Set<string>()
        : endedIn(
            await log.partsOf([
              ...new Set([...ids, ...enders.flatMap((r) => [r.id, ...targets(r, 'answers')])]),
            ]),
          );
    return (await log.scan({ ids })).filter((r) => !ended.has(r.id)).sort(inOrder);
  }
}

/** Whom the records of a concept among these are about, of those that can be read. */
function* entitiesIn(parts: readonly Part[], concept: string): Generator<string> {
  for (const { tile, rows } of parts)
    if (tile.concept === concept) for (const at of rows) yield tile.entities[at] as string;
}

const logs = new WeakMap<Reads, Newest>();
/** The one that a sealed log has, however many readers it has. */
export function newestOf(log: Reads): Newest {
  let found = logs.get(log);
  if (!found) logs.set(log, (found = new Newest(log, log.store as From)));
  return found;
}
