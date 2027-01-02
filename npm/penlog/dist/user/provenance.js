/**
 * Where the rows of an answer come from, and what that says of them. A row has one way or more to be derived, and each way is
 * the records that were joined to make it. Written with `+` between the ways and `·` between the records of each, that is the
 * row's provenance polynomial (Green, Karvounarakis and Tannen, 2007): `r1·s1 + r2·s1`.
 *
 * A semiring reads it. Each record is given a value, `times` joins those of one way, and `plus` joins the ways. A question that
 * is free asks nothing else of its rows, so reading the polynomial gives what the question would have given over records that carried those
 * values from the start. So a question is asked once, and its answer is read as a count, a cost, whom it rests on, or whether you trust it.
 *
 * @module
 */
import { SUM_PRODUCT } from './arrays.js';
import { REACHED, WHY } from './paths.js';
const bytesOf = new TextEncoder();
/** As the engine orders them: text by its bytes. */
function less(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string')
        return a < b;
    const [x, y] = [bytesOf.encode(a), bytesOf.encode(b)];
    const at = x.findIndex((v, i) => v !== y[i]);
    return at < 0
        ? x.length < y.length
        : at >= y.length
            ? false
            : x[at] < y[at];
}
/** One total of two, in any order. `null` adds nothing. */
function joined(total, a, b, times) {
    if (total === 'count')
        return a + (b === null ? 0 : times);
    if (a === null || b === null)
        return a ?? b;
    return less(a, b) === (total === 'max') ? b : a;
}
const textOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** The rows of a marked plan, with those that are alike made one. */
export function gathered(rows, { columns, marks, groups }) {
    const totals = columns.filter((c) => c.total !== null);
    const keys = columns.filter((c) => c.total === null).map((c) => c.name);
    const found = new Map();
    for (const one of rows) {
        const key = JSON.stringify([...keys, ...groups].map((n) => one[n]));
        let all = found.get(key);
        if (!all) {
            const none = (total, n) => total === 'count' ? 0 : total ? null : one[n];
            const row = Object.fromEntries(columns.map(({ name, total }) => [name, none(total, name)]));
            found.set(key, (all = { row, ways: new Map() }));
        }
        for (const { name, total } of totals)
            all.row[name] = joined(total, all.row[name], one[name], 1);
        const records = marks
            .flatMap((n) => (one[n] === null || one[n] === undefined ? [] : [one[n]]))
            .sort(textOrder);
        const adds = Object.fromEntries(totals.map(({ name }) => [name, one[name]]));
        const name = JSON.stringify([records, adds]);
        const had = all.ways.get(name);
        if (had)
            had.times++;
        else
            all.ways.set(name, { way: { records, times: 1, adds }, times: 1 });
    }
    return [...found]
        .sort(([a], [b]) => textOrder(a, b))
        .map(([, { row, ways }]) => ({
        row,
        ways: [...ways]
            .sort(([a], [b]) => textOrder(a, b))
            .map(([, { way, times }]) => ({ ...way, times })),
    }));
}
/** `x` added to itself until there are `n` of it. */
function often({ zero, plus }, x, n) {
    let out = zero;
    for (let [left, power] = [n, x]; left > 0; left = Math.floor(left / 2), power = plus(power, power))
        if (left % 2 === 1)
            out = plus(out, power);
    return out;
}
const valueOf = (from, id) => {
    const found = from.sources.get(id);
    if (!found)
        throw new Error(`no record ${id} is among the sources`);
    return found;
};
/** What each row is worth, in the order of `rows`. It says so of the row being there. Totals stay those of all its ways. */
export function readAs(from, { ring, of }) {
    const values = new Map();
    const value = (id) => {
        if (!values.has(id))
            values.set(id, of(valueOf(from, id)));
        return values.get(id);
    };
    return from.rows.map(({ row, ways }) => ({
        row,
        worth: ways
            .map((w) => often(ring, w.records.map(value).reduce((a, b) => ring.times(a, b), ring.one), w.times))
            .reduce((a, b) => ring.plus(a, b), ring.zero),
    }));
}
/** In how many ways a row is derived. */
export const COUNTED = { ring: SUM_PRODUCT, of: () => 1 };
/** Each least set of records that gives the row by itself. */
export const SETS = {
    ring: WHY.ring,
    of: (r) => [[r.id]],
};
/** Whether someone finds the row who takes only what these authors wrote. `writtenBy` says the same of a question asked again. */
export const trusting = (authors) => {
    const taken = new Set(authors);
    return { ring: REACHED.ring, of: (r) => taken.has(r.author) };
};
/** Of levels from the most open to the most closed: both at once need the more closed one, and a choice only the more open. `null` is closed to all. */
export function levels(order) {
    const [open] = order;
    if (open === undefined || new Set(order).size !== order.length)
        throw new Error('levels are named from the most open to the most closed, each once');
    const at = (x) => {
        const found = x === null ? order.length : order.indexOf(x);
        if (found < 0)
            throw new Error(`${x} is not one of the levels ${order.join(', ')}`);
        return found;
    };
    return {
        zero: null,
        one: open,
        plus: (a, b) => (at(a) <= at(b) ? a : b),
        times: (a, b) => (at(a) >= at(b) ? a : b),
    };
}
/**
 * The level each row has by its records: that of the most closed one it needs. With several ways to derive a row, the most open of them
 * counts, since it gives the row by itself. A row with a total needs all of its ways. This only says so, and keeps nobody from reading the row.
 */
export function levelOf(from, order, of) {
    const ring = levels(order);
    if (from.totals.length === 0)
        return readAs(from, { ring, of }).map(({ row, worth }) => ({ row, level: worth }));
    return from.rows.map(({ row, ways }) => ({
        row,
        level: ways
            .flatMap((w) => w.records.map((id) => of(valueOf(from, id))))
            .reduce(ring.times, ring.one),
    }));
}
