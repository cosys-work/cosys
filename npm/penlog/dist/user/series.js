/**
 * Time series: a number in the records of a concept, followed along their stamps. A record may hold one
 * number, or a stretch of them at an even step, and every reader here takes both alike.
 *
 * Bounds such as a count, a least and a greatest are settled, since a record that comes late can only
 * widen them. A mean, a percentile, the latest value and a change from one point to the next can all be
 * moved by a late record, so they are as held.
 *
 * @module
 */
import { among, amongNow, asHeld, rowsIn, settled, together, } from './answer.js';
const order = (a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : (a.place ?? 0) - (b.place ?? 0));
/** Tells `found` every number of a record that is of the time asked for. `place` is null when it is no list. */
export function eachNumber(tile, row, { path, step, from = -Infinity, to = Infinity }, found) {
    const stamp = tile.stamps[row];
    const every = typeof step === 'string' ? tile.value(step, row) : step;
    const list = step === undefined ? null : tile.cells(path, row);
    if (!list) {
        const value = stamp >= from && stamp <= to ? tile.value(path, row) : null;
        if (typeof value === 'number' && Number.isFinite(value))
            found(stamp, value, null);
        return;
    }
    if (typeof every !== 'number' || !(every > 0 && Number.isFinite(every)))
        return;
    const last = list.length - 1;
    // One place more on either side, and the time decides, since a step may have a fraction.
    const first = Math.max(0, Math.floor(last - (stamp - from) / every) - 1);
    const end = Math.min(last, Math.ceil(last - (stamp - to) / every) + 1);
    for (let i = first; i <= end; i++) {
        const at = stamp - (last - i) * every;
        const value = list[i];
        if (at >= from && at <= to && Number.isFinite(value))
            found(at, value, i);
    }
}
/** The same of all these records, in no order. */
function eachIn(parts, q, found) {
    for (const [tile, row] of rowsIn(parts))
        eachNumber(tile, row, q, (at, value, place) => found(tile, row, at, value, place));
}
function pointsIn(parts, q) {
    const out = [];
    eachIn(parts, q, (tile, row, at, value, place) => out.push({
        id: tile.ids[row],
        ...(place !== null && { place }),
        entity: tile.entities[row],
        at,
        value,
    }));
    return out.sort(order);
}
/** The records that may hold a number of the time asked for. A stretch that ends later may have begun by then. */
function near(q) {
    const { to, step, longest = Infinity, ...rest } = q;
    const end = to === undefined ? Infinity : step === undefined ? to : to + longest;
    return { ...rest, ...(end !== Infinity && { to: end }) };
}
const partsOf = (log, q) => amongNow(log, q.concept, near(q));
/** Every value, oldest first. */
export async function points(log, q) {
    const parts = await among(log, q.concept, near(q));
    return settled(pointsIn(parts, q), parts);
}
/** Where the bucket of a time begins. */
function bucketOf({ every, offset = 0 }) {
    if (!(every > 0 && Number.isFinite(every)))
        throw new Error('a bucket has a length');
    return (at) => Math.floor((at + offset) / every) * every - offset;
}
function grouped(parts, q) {
    const begins = bucketOf(q);
    const point = ({ tile, row, at, value, place }) => ({
        id: tile.ids[row],
        ...(place !== null && { place }),
        entity: tile.entities[row],
        at,
        value,
    });
    const out = new Map();
    /** Takes this number for the end when it lies further that way. */
    const ends = (end, way, tile, row, at, value, place) => {
        const away = (at - end.at) * way;
        if (away < 0)
            return;
        if (away === 0 && order(point({ tile, row, at, value, place }), point(end)) * way <= 0)
            return;
        end.tile = tile;
        end.row = row;
        end.at = at;
        end.value = value;
        end.place = place;
    };
    let [begin, group] = [NaN, out.get(NaN)];
    eachIn(parts, q, (tile, row, at, value, place) => {
        const here = begins(at);
        if (here !== begin)
            [begin, group] = [here, out.get(here)];
        if (!group) {
            const end = { tile, row, at, value, place };
            out.set(here, (group = { values: [value], first: { ...end }, last: end }));
            return;
        }
        group.values.push(value);
        ends(group.first, -1, tile, row, at, value, place);
        ends(group.last, 1, tile, row, at, value, place);
    });
    return [...out]
        .sort(([x], [y]) => x - y)
        .map(([at, { values, first, last }]) => [
        at,
        { values, first: point(first), last: point(last) },
    ]);
}
/** Smallest first, so devices that hold the same records add up to the same last digit. */
const sorted = (xs) => new Float64Array(xs).sort();
const total = (xs) => xs.reduce((a, b) => a + b, 0);
/**
 * One bucket for each stretch of time that has a number. Each is a set of bounds: at least this
 * many, a least at most this, a greatest at least this. A bucket stays and its bounds only widen.
 */
export async function buckets(log, s) {
    const parts = await among(log, s.concept, near(s));
    const begins = bucketOf(s);
    const out = new Map();
    eachIn(parts, s, (_, __, time, value) => {
        const at = begins(time);
        const b = out.get(at);
        if (!b)
            return void out.set(at, { at, count: 1, least: value, greatest: value });
        b.count++;
        if (value < b.least)
            b.least = value;
        if (value > b.greatest)
            b.greatest = value;
    });
    return settled([...out.values()].sort((a, b) => a.at - b.at), parts);
}
/** Gaps given in one answer. More is taken for a mistake in the length of a bucket. */
const MOST_GAPS = 100_000;
/** Buckets with everything a chart needs. */
export async function windows(log, q) {
    for (const p of q.percentiles ?? [])
        if (!(p > 0 && p <= 100))
            throw new Error('a percentile is above 0 and at most 100');
    const parts = await partsOf(log, q);
    const full = grouped(parts, q).map(([at, { values: all, first, last }]) => {
        const values = sorted(all);
        const sum = total(values);
        const mean = sum / values.length;
        const spread = sorted(values.map((x) => (x - mean) ** 2));
        return {
            at,
            count: values.length,
            least: values[0],
            greatest: values[values.length - 1],
            sum,
            mean,
            first: first.value,
            last: last.value,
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
    for (const p of pointsIn(parts, q))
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
    for (const p of pointsIn(parts, q)) {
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
    const wide = { ...q, ...from };
    const parts = await partsOf(log, wide);
    const held = new Map();
    const out = [];
    for (const p of pointsIn(parts, wide)) {
        const recent = (held.get(p.entity) ?? []).filter((x) => x.at > p.at - q.over);
        recent.push(p);
        held.set(p.entity, recent);
        if (q.from === undefined || p.at >= q.from)
            out.push({
                ...p,
                count: recent.length,
                mean: total(sorted(recent.map((x) => x.value))) / recent.length,
            });
    }
    return asHeld(out, parts);
}
/** Puts beside each value of one series the latest of another, such as a setting beside a measurement. */
export async function matched(log, q) {
    const [left, right] = await Promise.all([partsOf(log, q.left), partsOf(log, q.right)]);
    const by = new Map();
    for (const p of pointsIn(right, q.right)) {
        const list = by.get(p.entity);
        if (list)
            list.push(p);
        else
            by.set(p.entity, [p]);
    }
    const next = new Map();
    const value = pointsIn(left, q.left).map((p) => {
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
    return asHeld(value, together([...left, ...right]));
}
