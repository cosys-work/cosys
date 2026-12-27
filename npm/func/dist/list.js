import { just, nothing } from './maybe.js';
/** A list of the arguments. */
export const of = (...items) => items;
/** The list with nothing in it. */
export const empty = [];
/** The whole numbers from `start` up to, but not including, `end`. */
export const range = (start, end) => Array.from({ length: Math.max(0, Math.ceil(end - start)) }, (_, i) => start + i);
/** The item at an index, counting from the end when it is negative. */
export const at = (index) => (items) => {
    const i = index < 0 ? items.length + index : index;
    return Number.isInteger(i) && i >= 0 && i < items.length ? just(items[i]) : nothing;
};
/** The first item, if there is one. */
export const head = at(0);
/** The last item, if there is one. */
export const last = at(-1);
/** The first item that passes the check. */
export const find = (check) => (items) => {
    const i = items.findIndex((a) => check(a));
    return i < 0 ? nothing : just(items[i]);
};
/** Changes every item. */
export const map = (f) => (items) => items.map((a) => f(a));
/** Turns each item into a list, and joins the lists. */
export const flatMap = (f) => (items) => items.flatMap((a) => f(a));
/** Every function with every item, function by function. */
export const apply = (items) => (fs) => fs.flatMap((f) => items.map((a) => f(a)));
/** Keeps the items that pass the check. */
export const filter = (check) => (items) => items.filter((a) => check(a));
/** Maps, and keeps only what was found. */
export const filterMap = (f) => (items) => items.flatMap((a) => {
    const found = f(a);
    return found.type === 'just' ? [found.value] : [];
});
/** Folds from the left: `reduce(z, f)([a, b])` is `f(f(z, a), b)`. */
export const reduce = (start, f) => (items) => items.reduce((total, a) => f(total, a), start);
/** Combines a list with a monoid. An empty list gives the monoid's `empty`. */
export const fold = (monoid) => (items) => reduce(monoid.empty, monoid.combine)(items);
/** Turns each item into something that combines, and combines them, in one pass. */
export const foldMap = (monoid, f) => (items) => reduce(monoid.empty, (total, a) => monoid.combine(total, f(a)))(items);
/** `[those that pass, those that do not]`. */
export const partition = (check) => (items) => {
    const yes = [];
    const no = [];
    for (const a of items)
        (check(a) ? yes : no).push(a);
    return [yes, no];
};
/** Groups by a key, with keys in the order they first appear. */
export const groupBy = (key) => (items) => {
    const groups = new Map();
    for (const a of items) {
        const k = key(a);
        const group = groups.get(k);
        if (group)
            group.push(a);
        else
            groups.set(k, [a]);
    }
    return groups;
};
/** Pairs up two lists, stopping at the end of the shorter. */
export const zip = (others) => (items) => items.slice(0, others.length).map((a, i) => [a, others[i]]);
/** Cuts a list into lists of `size`; the last may be shorter. */
export const chunk = (size) => (items) => {
    if (!Number.isInteger(size) || size < 1)
        throw new RangeError('chunk: size must be a whole number of 1 or more');
    return range(0, Math.ceil(items.length / size)).map((i) => items.slice(i * size, (i + 1) * size));
};
/** Sorts by a key. Items with the same key keep their order. */
export const sortBy = (key) => (items) => items
    .map((a) => [key(a), a])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, a]) => a);
/**
 * Maps with a function that gives its answer in some context, and turns the list of contexts into
 * one context holding a list. With `Maybe.monad` that is "all of them, or nothing".
 */
export const traverse = (F) => (f) => (items) => {
    const grown = items.reduce((done, a) => F.apply(f(a))(F.map((chain) => (b) => [chain, b])(done)), F.pure(null));
    return F.map((chain) => {
        const out = [];
        for (let link = chain; link; link = link[0])
            out.push(link[1]);
        return out.reverse();
    })(grown);
};
/** The monad of lists. */
export const monad = { pure: of, map, apply, flatMap };
