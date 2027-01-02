/**
 * Keys that were stolen, and what becomes of what they signed. A report is a record by somebody else: a
 * manager of the group, or a recovery key that is kept away from every device. It names the stolen key, and the
 * records by it that count because whoever reports it held them already.
 *
 * From then on a record by that key waits at the door, until a report says that it counts or refuses it. One that a
 * device held before the report came stays as it is: nothing that could be read is closed by a report alone.
 *
 * Nothing here is taken back. A key that was reported stays so, and its owner goes on with another. Of a record that one
 * report counts and another refuses, it counts.
 *
 * All of it is in the refs, which a sealed record leaves readable. They name keys and ids, and never a person.
 *
 * | role | on | points at |
 * | --- | --- | --- |
 * | `stolen` | a report | the key that was stolen |
 * | `counts` | a report | a record by that key that counts |
 * | `refuses` | a report | a record by that key that does not |
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { NOT_YET, OPEN, type DoorAnswer } from './log.ts';
import { MEMBERSHIP } from './members.ts';
import { COUNTS, REFUSES, SEAL, STAMP } from './seals.ts';

/** The concept of a report: a key was stolen, and these of its records count. */
export const STOLEN_KEY = 'stolen-key@1';
/** The role that points from a report to the key that was stolen. */
export const STOLEN = 'stolen';

/**
 * What others stand on: who belongs, what is sealed, who signed. Refused later, it would take with it what was decided by
 * it. So it waits until it is counted, and one that came before the report is undone by another change.
 */
const STOOD_ON: ReadonlySet<string> = new Set([
  ...OPEN,
  'signature@1',
  MEMBERSHIP,
  SEAL,
  STAMP,
  STOLEN_KEY,
]);

/** How many records one report names, at most. */
const ON_A_REPORT = 10_000;

type Refs = Rec['refs'];
type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'refs'>;

const targets = (refs: Refs, role: string): string[] => [
  ...new Set(refs.filter((x) => x.role === role).map((x) => x.target)),
];

/**
 * The reports that are known here. Give one to `PenLog.open` as `stolen`: the log reads the reports that it holds, asks this
 * before its own door, and closes what is refused.
 */
export class StolenKeys {
  /** The keys that were reported. */
  private readonly keys = new Set<string>();
  /** By the record, whoever said that it counts and whoever refused it. */
  private readonly counting = new Map<string, Set<string>>();
  private readonly refusing = new Map<string, Set<string>>();

  /**
   * `mayReport` says whether the author of a report may make it, as a door does: `groups.mayManage(r)`, say, or that it is the
   * recovery key. Every device must answer alike, and once it says yes it must stay yes.
   */
  constructor(private readonly mayReport: (report: Head) => DoorAnswer) {}

  /** Takes in reports that are held, which passed the door when they came. */
  learn(records: Iterable<Head>): void {
    for (const r of records) {
      const [key] = targets(r.refs, STOLEN);
      if (r.concept !== STOLEN_KEY || key === undefined) continue;
      this.keys.add(key);
      for (const [role, by] of [
        [COUNTS, this.counting],
        [REFUSES, this.refusing],
      ] as const)
        for (const id of targets(r.refs, role)) by.set(id, (by.get(id) ?? new Set()).add(r.author));
    }
  }

  /** Whether this key was reported. */
  has(key: string): boolean {
    return this.keys.has(key);
  }

  /** What a door says of a record, where `rest` is what it says when no key is stolen. */
  mayWrite<R extends Head>(r: R, rest: (r: R) => DoorAnswer): DoorAnswer {
    const said = this.settled(r);
    if (said === null) return NOT_YET;
    // It may share a tile with others, which have to come in. The log shows it as closed.
    if (said === 'refused') return null;
    if (r.concept !== STOLEN_KEY) return rest(r);
    const [key, ...more] = targets(r.refs, STOLEN);
    if (key === undefined || more.length > 0) return 'a report names one key';
    if (key === r.author) return 'a key is reported by another';
    return this.mayReport(r) ?? rest(r);
  }

  /** `counts` too for a record by a key that nobody reported. `null` while it waits to be counted or refused. */
  settled(r: Pick<Head, 'id' | 'concept' | 'author'>): 'counts' | 'refused' | null {
    if (!this.keys.has(r.author) || this.saidBy(this.counting, r)) return 'counts';
    return this.saidBy(this.refusing, r) && !STOOD_ON.has(r.concept) ? 'refused' : null;
  }

  /** Every record that a report names. */
  named(): string[] {
    return [...new Set([...this.counting.keys(), ...this.refusing.keys()])];
  }

  private saidBy(by: ReadonlyMap<string, ReadonlySet<string>>, r: Pick<Head, 'id' | 'author'>) {
    // Not by the key itself, which would then speak for whoever stole it.
    return [...(by.get(r.id) ?? [])].some((who) => who !== r.author);
  }
}

/**
 * The refs of the reports that say a key was stolen, and which of its records count or do not. There is more than one only
 * when they name very many records: save them all together. Give the epoch its author knows beside them (`inEpoch`).
 */
export function reportOf(
  key: string,
  { counts = [], refuses = [] }: { counts?: readonly string[]; refuses?: readonly string[] } = {},
): Refs[] {
  const named = [
    ...[...new Set(counts)].sort().map((target) => ({ role: COUNTS, target })),
    ...[...new Set(refuses)].sort().map((target) => ({ role: REFUSES, target })),
  ];
  const out: Refs[] = [];
  do out.push([{ role: STOLEN, target: key }, ...named.splice(0, ON_A_REPORT)]);
  while (named.length > 0);
  return out;
}
