/**
 * Who belongs to a group, and as of when. A change of membership is a record that says which
 * changes its author knew. An epoch is a set of such changes with all that they knew. So epochs are ordered by
 * containment and not by a number: two managers who change a group apart make two epochs, nobody has to win, and the
 * next change knows both.
 *
 * A record names the epoch its author knew. Whether the author belonged is asked as of that epoch, needs only
 * changes that are there, and is never answered another way later.
 *
 * All of it is in the refs, which a sealed record leaves readable. They name keys and ids, and never a person.
 *
 * | role | on | points at |
 * | --- | --- | --- |
 * | `knows` | a change | an earlier change. A change that knows none begins a group, and its id is the group's |
 * | `adds` | a change | the key of a new member |
 * | `manages` | a change | the key of a new member who may change the group too |
 * | `removes` | a change | the key of someone who is out |
 * | `epoch` | any other record | the changes its author knew |
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { bit, has, within } from './bits.ts';
import { NOT_YET, type DoorAnswer } from './log.ts';
import type { Order } from './order.ts';

/** The concept of a record that begins a group or changes who is in it. */
export const MEMBERSHIP = 'membership@1';
/** The role that points from a change to an earlier one its author knew. */
export const KNOWS = 'knows';
/** The role that points from a change to the key of a new member. */
export const ADDS = 'adds';
/** The role that points from a change to the key of a new member who may change the group too. */
export const MANAGES = 'manages';
/** The role that points from a change to the key of someone who is out. */
export const REMOVES = 'removes';
/**
 * The role that points from any other record to the changes its author knew. Whether the author belonged is
 * asked as of these.
 */
export const EPOCH = 'epoch';

type Refs = Rec['refs'];
type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'refs'>;

/** A group as it stood when its members knew some of its changes. */
export interface Epoch {
  readonly group: string;
  /** Everyone in it, managers too. */
  readonly members: ReadonlySet<string>;
  readonly managers: ReadonlySet<string>;
  /** The changes that no other in it knew: enough to name it. */
  readonly heads: readonly string[];
}

/** What one change does to a group, by the keys of those it is about. */
export interface Changes {
  readonly adds?: readonly string[];
  readonly manages?: readonly string[];
  /** Somebody removed and added in one change stays, with only what is added here. */
  readonly removes?: readonly string[];
}

/** One change, once everything it knew is here. Sets of changes are bits, by the order they were learned in. */
interface Change {
  readonly id: string;
  readonly at: number;
  readonly group: number;
  readonly author: string;
  /** What it knew, and itself. */
  readonly past: bigint;
  readonly heads: readonly string[];
  readonly adds: ReadonlySet<string>;
  readonly manages: ReadonlySet<string>;
  readonly removes: ReadonlySet<string>;
}
interface State {
  readonly members: ReadonlySet<string>;
  readonly managers: ReadonlySet<string>;
}

/** Epochs worked out and kept at hand. */
const KEPT = 256;
/** Changes waited for at once. Anyone may name one that never comes. */
const MOST_WAITING = 1000;

const targets = (refs: Refs, role: string): string[] => [
  ...new Set(refs.filter((x) => x.role === role).map((x) => x.target)),
];

/**
 * The changes of membership that are known here, and the epochs they make. Read those held with `learn` when
 * the log is opened, and ask `mayWrite` in its door.
 */
export class Groups {
  private readonly changes: Change[] = [];
  private readonly byId = new Map<string, Change>();
  /** Changes that can never count, and why. An id is the hash of its content, so none is judged twice. */
  private readonly refused = new Map<string, string>();
  /** Changes that wait for one they knew, by what they wait for. */
  private readonly waiting = new Map<string, Head[]>();
  private readonly states = new Map<bigint, State>();

  /**
   * Anyone can begin a group, so `trusts` says which ones may write here. It is asked with the group's id
   * and the key that began it. Once yes, it must stay yes. The records of any other group wait.
   */
  constructor(private readonly trusts: (group: string, by: string) => boolean) {}

  /** Takes in changes in any order. One that waits for another counts once that one is here. */
  learn(records: Iterable<Head>): void {
    for (const r of records) if (r.concept === MEMBERSHIP) this.judge(r);
  }

  /**
   * What a door says of a record's author. A change of membership is judged and learned. Any other has to name
   * its `epoch`, and its author has to belong as of then. `NOT_YET` while a change it names is not here.
   *
   * It does not say that the author still belongs: somebody who was removed can go on naming the old epoch.
   * Whether such a record counts is for a seal (`Seals`), or for the app to show.
   */
  mayWrite(r: Head): DoorAnswer {
    if (r.concept === MEMBERSHIP) {
      const said = this.judge(r);
      return said === null ? this.trusted((this.byId.get(r.id) as Change).past) : said;
    }
    const names = targets(r.refs, EPOCH);
    if (names.length === 0) return 'it names no epoch';
    const known = this.unionOf(names);
    if (typeof known !== 'bigint') return known;
    return this.stateOf(known).members.has(r.author)
      ? this.trusted(known)
      : 'its author did not belong in the epoch it names';
  }

  /**
   * What a door says of a record that only a manager may write, as a report that a key was stolen is. It names its `epoch`, and
   * its author has to manage the group as of then.
   */
  mayManage(r: Head): DoorAnswer {
    const names = targets(r.refs, EPOCH);
    if (names.length === 0) return 'it names no epoch';
    const known = this.unionOf(names);
    if (typeof known !== 'bigint') return known;
    return this.stateOf(known).managers.has(r.author)
      ? this.trusted(known)
      : 'its author did not manage the group in the epoch it names';
  }

  /** The epoch of these changes and all they knew, or `null` while one of them is not here. */
  epoch(changes: readonly string[]): Epoch | null {
    const known = changes.length > 0 && this.unionOf(changes);
    return typeof known === 'bigint' ? this.epochOf(known) : null;
  }

  /** The epoch of every change of a group that is known here, or `null` when it is not. */
  now(group: string): Epoch | null {
    const first = this.byId.get(group);
    if (!first || first.group !== first.at) return null;
    let all = 0n;
    for (const c of this.changes) if (c.group === first.at) all |= bit(c.at);
    return this.epochOf(all);
  }

  /** How `a` stands to `b`: it `contains` it when it knew every change that `b` did, and more. `null` when one is not known here. */
  orderOf(a: Epoch, b: Epoch): Order | null {
    const [x, y] = [this.unionOf(a.heads), this.unionOf(b.heads)];
    if (typeof x !== 'bigint' || typeof y !== 'bigint') return null;
    if (x === y) return 'same';
    return within(y, x) ? 'contains' : within(x, y) ? 'within' : 'apart';
  }

  private trusted(known: bigint): null | typeof NOT_YET {
    const first = this.changes.find((c) => c.at === c.group && has(known, c.at)) as Change;
    return this.trusts(first.id, first.author) ? null : NOT_YET;
  }

  /** The changes named and all they knew, or what a door says when that cannot be told. */
  private unionOf(names: readonly string[]): bigint | Exclude<DoorAnswer, null> {
    const found = names.map((id) => this.byId.get(id));
    const never = names.find((id) => this.refused.has(id));
    if (never !== undefined) return `it names ${never}, which does not count`;
    if (new Set(found.map((c) => c?.group).filter((g) => g !== undefined)).size > 1)
      return 'it names epochs of two groups';
    if (found.some((c) => !c)) return NOT_YET;
    return found.reduce((all, c) => all | (c as Change).past, 0n);
  }

  private judge(r: Head): DoorAnswer {
    if (this.byId.has(r.id)) return null;
    const again = this.refused.get(r.id);
    if (again !== undefined) return again;
    const said = this.weigh(r);
    if (said === NOT_YET) {
      const missing = targets(r.refs, KNOWS).find((id) => !this.byId.has(id)) as string;
      const others = this.waiting.get(missing) ?? [];
      // One that finds no room is asked about again when its tile is next pulled.
      if (this.waiting.size < MOST_WAITING && !others.some((x) => x.id === r.id))
        this.waiting.set(missing, [...others, r]);
      return said;
    }
    if (said !== null) this.refused.set(r.id, said);
    const next = this.waiting.get(r.id) ?? [];
    this.waiting.delete(r.id);
    for (const x of next) this.judge(x);
    return said;
  }

  /** Judges a change on what it knew alone, so that every device says the same of it. */
  private weigh(r: Head): DoorAnswer {
    const knew = targets(r.refs, KNOWS);
    const [adds, manages, removes] = [ADDS, MANAGES, REMOVES].map(
      (role) => new Set(targets(r.refs, role)),
    ) as [Set<string>, Set<string>, Set<string>];
    const known = this.unionOf(knew);
    if (typeof known !== 'bigint') return known;
    const at = this.changes.length;
    const first = knew.length === 0;
    if (first) {
      if (removes.size > 0) return 'a new group has nobody to remove';
      manages.add(r.author);
    } else {
      const { members, managers } = this.stateOf(known);
      const leaves = adds.size + manages.size === 0 && removes.size === 1 && removes.has(r.author);
      if (!managers.has(r.author) && !(leaves && members.has(r.author)))
        return 'its author did not manage the group';
    }
    const change: Change = {
      id: r.id,
      at,
      group: first ? at : (this.byId.get(knew[0] as string) as Change).group,
      author: r.author,
      past: known | bit(at),
      heads: knew,
      adds,
      manages,
      removes,
    };
    this.changes.push(change);
    if (!first && this.workOut(change.past).managers.size === 0) {
      this.changes.pop();
      return 'it would leave the group without a manager';
    }
    this.byId.set(r.id, change);
    return null;
  }

  private epochOf(known: bigint): Epoch {
    const all = this.changes.filter((c) => has(known, c.at));
    const inner = new Set(all.flatMap((c) => c.heads));
    return {
      group: (this.changes[all[0]?.group as number] as Change).id,
      ...this.stateOf(known),
      heads: all
        .map((c) => c.id)
        .filter((id) => !inner.has(id))
        .sort(),
    };
  }

  private stateOf(known: bigint): State {
    const kept = this.states.get(known);
    if (kept) return kept;
    const state = this.workOut(known);
    this.states.set(known, state);
    if (this.states.size > KEPT) this.states.delete(this.states.keys().next().value as bigint);
    return state;
  }

  /**
   * Whoever was added is in, unless a removal stands that the one who added them did not know. So of an adding
   * and a removal made apart the removal wins, and somebody comes back by an adding that knew it.
   *
   * What a removed manager added without knowing of the removal does not count, and neither does what those they let in
   * added. Their removals do count: apart from a seal nothing tells who was first, and a mistake here
   * keeps somebody out and lets nobody in.
   */
  private workOut(known: bigint): State {
    const all = this.changes.filter((c) => has(known, c.at));
    const removals = new Map<string, Change[]>();
    for (const c of all)
      for (const who of c.removes) removals.set(who, [...(removals.get(who) ?? []), c]);
    const stands = (who: string, by: Change, asOf: bigint): boolean =>
      (removals.get(who) ?? []).every((x) => !has(asOf, x.at) || has(by.past, x.at));

    const counting: Change[] = [];
    for (const c of all) {
      // Every change it knew was learned before it, so those that count are known by now.
      const apart = (removals.get(c.author) ?? []).some(
        (x) => !has(c.past, x.at) && !has(x.past, c.at),
      );
      const allowed =
        c.at === c.group ||
        counting.some(
          (by) =>
            has(c.past, by.at) &&
            by.manages.has(c.author) &&
            stands(c.author, by, c.past & ~bit(c.at)),
        );
      if (!apart && allowed) counting.push(c);
    }
    const members = new Set<string>();
    const managers = new Set<string>();
    for (const c of counting) {
      for (const who of c.manages) if (stands(who, c, known)) managers.add(who);
      for (const who of [...c.adds, ...c.manages]) if (stands(who, c, known)) members.add(who);
    }
    return { members, managers };
  }
}

/** The refs of a change to a group as it stood in `from`, or of a new group for `null`. */
export const changeOf = (from: Epoch | null, { adds, manages, removes }: Changes): Refs => [
  ...refsTo(KNOWS, from?.heads),
  ...refsTo(ADDS, adds),
  ...refsTo(MANAGES, manages),
  ...refsTo(REMOVES, removes),
];

/** The refs by which a record names the epoch its author knows. */
export const inEpoch = (epoch: Epoch): Refs => refsTo(EPOCH, epoch.heads);

const refsTo = (role: string, to: readonly string[] = []): Refs =>
  [...new Set(to)].sort().map((target) => ({ role, target }));
