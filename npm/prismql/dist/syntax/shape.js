/**
 * What the syntaxes share: a request with what its answer is made into, and the part of a row a call asked for.
 *
 * @module
 */
export const WHOLE = { columns: null, relations: {} };
/** The id and the marks stay, as in every row of PrismQL. */
const KEPT = ['id', 'replacedBy', 'endedBy'];
export function partOf(row, part) {
    if (Array.isArray(row))
        return row.map((x) => partOf(x, part));
    if (row === null)
        return null;
    return Object.fromEntries(Object.entries(row).flatMap(([k, v]) => Object.hasOwn(part.relations, k)
        ? [[k, partOf(v, part.relations[k])]]
        : part.columns === null || part.columns.has(k) || KEPT.includes(k)
            ? [[k, v]]
            : []));
}
/** The `include` that reads every relation a part names. */
export function includeOf(part) {
    const all = Object.entries(part.relations);
    if (all.length === 0)
        return undefined;
    return Object.fromEntries(all.map(([k, inner]) => {
        const deeper = includeOf(inner);
        return [k, deeper ? { include: deeper } : true];
    }));
}
/** Drops the keys that hold `undefined`. */
export const present = (x) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined));
/**
 * One filter that asks all of these. They are laid into one object where no key repeats, so that a
 * read of one entity still says so at the top, which is what a close and a bounded sum look at.
 */
export function all(parts) {
    const flat = parts.flatMap((p) => Object.keys(p).length === 1 && Array.isArray(p['AND']) ? p['AND'] : [p]);
    const keys = flat.flatMap((p) => Object.keys(p));
    return new Set(keys).size === keys.length ? Object.assign({}, ...flat) : { AND: flat };
}
