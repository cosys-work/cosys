/**
 * Sets under containment. What two devices hold is seldom one after the other: each may have records that the
 * other lacks. So logs, snapshots and whatever is named by its records are ordered by X contains Y, which
 * leaves some of them apart, and never by a number or a time.
 *
 * @module
 */
const holdsAll = (a, b) => {
    if (a.size < b.size)
        return false;
    for (const x of b)
        if (!a.has(x))
            return false;
    return true;
};
/** How `a` stands to `b`. It is a partial order, and the union of two sets is the least that contains both. */
export function orderOf(a, b) {
    if (holdsAll(a, b))
        return a.size === b.size ? 'same' : 'contains';
    return holdsAll(b, a) ? 'within' : 'apart';
}
