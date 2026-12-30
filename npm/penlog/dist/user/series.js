/**
 * Time series: a number in the records of a concept, followed along their stamps.
 *
 * Bounds such as a count, a least and a greatest are settled, since a record that comes late can only
 * widen them. A mean, a percentile, the latest value and a change from one point to the next can all be
 * moved by a late record, so they are as held.
 *
 * @module
 */
import { closedRows } from '../kernel/log.js';
import { among, asHeld, rowsIn, settled } from './answer.js';
const order = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
function pointsIn(parts, path) {
    const out = [];
    for (const [tile, at] of rowsIn(parts)) {
        const value = tile.value(path, at);
        if (typeof value === 'number' && Number.isFinite(value))
            out.push({
                id: tile.ids[at],
                entity: tile.entities[at],
                at: tile.stamps[at],
                value,
            });
    }
    return out.sort(order);
}
/** The parts to read, without the rows that another record of the concept supersedes. */
async function partsOf(log, q) {
    const parts = await among(log, q.concept, q);
    if (!q.current)
        return parts;
    const old = new Set();
    // All of them: a correction may be stamped later, belong to nobody here, or have been redacted.
    for (const { tile, rows, closed } of await log.parts([q.concept]))
        for (const at of [...rows, ...closedRows(closed)])
            for (const x of tile.refs(at))
                if (x.role === 'supersedes')
                    old.add(x.target);
    return parts.map((p) => ({
        ...p,
        rows: p.rows.filter((at) => !old.has(p.tile.ids[at])),
    }));
}
/** Every value, oldest first. */
export async function points(log, q) {
    const parts = await among(log, q.concept, q);
    return settled(pointsIn(parts, q.path), parts);
}
function grouped(found, s) {
    if (!(s.every > 0 && Number.isFinite(s.every)))
        throw new Error('a bucket has a length');
    const offset = s.offset ?? 0;
    const out = new Map();
    for (const p of found) {
        const at = Math.floor((p.at + offset) / s.every) * s.every - offset;
        const list = out.get(at);
        if (list)
            list.push(p);
        else
            out.set(at, [p]);
    }
    return out;
}
const bucket = (at, xs) => ({
    at,
    count: xs.length,
    least: xs.reduce((n, x) => Math.min(n, x.value), Infinity),
    greatest: xs.reduce((n, x) => Math.max(n, x.value), -Infinity),
});
/** Smallest first, so devices that hold the same records add up to the same last digit. */
const sorted = (xs) => xs.map((x) => x.value).sort((a, b) => a - b);
const total = (xs) => xs.reduce((a, b) => a + b, 0);
/**
 * One bucket for each stretch of time that has a number. Each is a set of bounds: at least this
 * many, a least at most this, a greatest at least this. A bucket stays and its bounds only widen.
 */
export async function buckets(log, s) {
    const parts = await among(log, s.concept, s);
    const found = grouped(pointsIn(parts, s.path), s);
    return settled([...found].map(([at, xs]) => bucket(at, xs)), parts);
}
/** Gaps given in one answer. More is taken for a mistake in the length of a bucket. */
const MOST_GAPS = 100_000;
/** Buckets with everything a chart needs. */
export async function windows(log, q) {
    for (const p of q.percentiles ?? [])
        if (!(p > 0 && p <= 100))
            throw new Error('a percentile is above 0 and at most 100');
    const parts = await partsOf(log, q);
    const full = [...grouped(pointsIn(parts, q.path), q)].map(([at, xs]) => {
        const values = sorted(xs);
        const mean = total(values) / values.length;
        const spread = values.map((x) => (x - mean) ** 2).sort((a, b) => a - b);
        return {
            ...bucket(at, xs),
            sum: total(values),
            mean,
            first: xs[0].value,
            last: xs.at(-1).value,
            deviation: Math.sqrt(total(spread) / values.length),
            percentiles: Object.fromEntries((q.percentiles ?? []).map((p) => [
                String(p),
                values[Math.ceil((p * values.length) / 100) - 1],
            ])),
        };
    });
    if (!q.gaps)
        return asHeld(full, parts);
    const out = [];
    for (const w of full) {
        const before = out.at(-1);
        if (before) {
            const steps = Math.round((w.at - before.at) / q.every);
            if (out.length + steps > MOST_GAPS + full.length)
                throw new Error('there are too many gaps to show; ask for longer buckets');
            for (let i = 1; i < steps; i++)
                out.push({
                    at: before.at + i * q.every,
                    count: 0,
                    filled: q.gaps === 'show'
                        ? null
                        : q.gaps === 'previous'
                            ? before.mean
                            : before.mean + ((w.mean - before.mean) * i) / steps,
                });
        }
        out.push(w);
    }
    return asHeld(out, parts);
}
/** Each bucket's bounds and its mean. */
export async function means(log, s) {
    const answer = await windows(log, { ...s, percentiles: [] });
    return {
        ...answer,
        value: answer.value.map(({ at, count, least, greatest, mean }) => ({
            at,
            count,
            least,
            greatest,
            mean,
        })),
    };
}
/** The last value of each entity, up to `to` when that is given. */
export async function latest(log, q) {
    const parts = await partsOf(log, q);
    const last = new Map();
    for (const p of pointsIn(parts, q.path))
        last.set(p.entity, p);
    return asHeld([...last.values()].sort((a, b) => (a.entity < b.entity ? -1 : 1)), parts);
}
/** How each value differs from the one before it, entity by entity. `per` is a unit of time for the rate. */
export async function changes(log, q) {
    const per = q.per ?? 1;
    if (!(per > 0))
        throw new Error('a rate is over some time');
    const parts = await partsOf(log, q);
    const last = new Map();
    const out = [];
    for (const p of pointsIn(parts, q.path)) {
        const before = last.get(p.entity);
        last.set(p.entity, p);
        if (!before)
            continue;
        const change = p.value - before.value;
        out.push({
            ...p,
            before,
            change,
            rate: p.at === before.at ? null : (change * per) / (p.at - before.at),
        });
    }
    return asHeld(out, parts);
}
/** For each value, the mean of its entity's values in the stretch `over` that ends with it. */
export async function moving(log, q) {
    if (!(q.over > 0))
        throw new Error('a moving mean is over some time');
    // Values before `from` belong to the first stretches, so they are read and not given back.
    const from = q.from === undefined ? {} : { from: q.from - q.over };
    const parts = await partsOf(log, { ...q, ...from });
    const held = new Map();
    const out = [];
    for (const p of pointsIn(parts, q.path)) {
        const near = (held.get(p.entity) ?? []).filter((x) => x.at > p.at - q.over);
        near.push(p);
        held.set(p.entity, near);
        if (q.from === undefined || p.at >= q.from)
            out.push({ ...p, count: near.length, mean: total(sorted(near)) / near.length });
    }
    return asHeld(out, parts);
}
/** Puts beside each value of one series the latest of another, such as a setting beside a measurement. */
export async function matched(log, q) {
    const [left, right] = await Promise.all([partsOf(log, q.left), partsOf(log, q.right)]);
    const by = new Map();
    for (const p of pointsIn(right, q.right.path)) {
        const list = by.get(p.entity);
        if (list)
            list.push(p);
        else
            by.set(p.entity, [p]);
    }
    const next = new Map();
    const value = pointsIn(left, q.left.path).map((p) => {
        const list = by.get(p.entity) ?? [];
        let i = next.get(p.entity) ?? 0;
        while (i < list.length && list[i].at <= p.at)
            i++;
        next.set(p.entity, i);
        const found = list[i - 1];
        return {
            left: p,
            right: found && p.at - found.at <= (q.most ?? Infinity) ? found : null,
        };
    });
    // One concept read twice is one set of records.
    const all = new Map();
    const tiles = new Map([...left, ...right].map((p) => [p.tile.id, p]));
    for (const { tile, rows } of [...left, ...right]) {
        const set = all.get(tile.id) ?? new Set();
        for (const at of rows)
            set.add(at);
        all.set(tile.id, set);
    }
    return asHeld(value, [...tiles].map(([id, p]) => ({ ...p, rows: [...all.get(id)] })));
}
