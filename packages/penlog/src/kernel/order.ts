/**
 * Sets under containment. What two devices hold is seldom one after the other: each may have records that the
 * other lacks. So logs, snapshots and whatever is named by its records are ordered by X contains Y, which
 * leaves some of them apart, and never by a number or a time.
 *
 * @module
 */

/** How one set stands to another: `apart` when each holds something that the other lacks. */
export type Order = 'same' | 'contains' | 'within' | 'apart';

const holdsAll = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean => {
  if (a.size < b.size) return false;
  for (const x of b) if (!a.has(x)) return false;
  return true;
};

/** How `a` stands to `b`. It is a partial order, and the union of two sets is the least that contains both. */
export function orderOf<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): Order {
  if (holdsAll(a, b)) return a.size === b.size ? 'same' : 'contains';
  return holdsAll(b, a) ? 'within' : 'apart';
}
