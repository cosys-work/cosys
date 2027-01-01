/**
 * Vectors, searched exactly unless asked otherwise. A tile keeps its vectors side by side, so a search
 * is one pass over plain numbers. `nearest` can measure only the likely ones, which may miss one.
 * `within` never does, since it promises that its answer only grows.
 *
 * @module
 */
import { amongNow, asHeld, standing, } from './answer.js';
import { searchFar } from './far.js';
import { likely } from './sketch.js';
/** Lengths of a tile's vectors. A tile never changes, so they are worked out once. */
const lengths = new WeakMap();
function lengthsOf(data, size) {
    let out = lengths.get(data);
    if (!out) {
        out = new Float64Array(data.length / size);
        for (let i = 0, p = 0; i < out.length; i++) {
            let sum = 0;
            for (let j = 0; j < size; j++, p++)
                sum += data[p] * data[p];
            out[i] = Math.sqrt(sum);
        }
        lengths.set(data, out);
    }
    return out;
}
/**
 * The sum of products, or of squared differences, of `to` and the numbers from `start` on. Four sums
 * side by side let the processor work ahead. Every vector is added up in this order, so devices agree
 * to the last digit.
 */
function product(data, start, to) {
    const size = to.length;
    let [a, b, c, d, j] = [0, 0, 0, 0, 0];
    for (; j + 3 < size; j += 4) {
        a += data[start + j] * to[j];
        b += data[start + j + 1] * to[j + 1];
        c += data[start + j + 2] * to[j + 2];
        d += data[start + j + 3] * to[j + 3];
    }
    for (; j < size; j++)
        a += data[start + j] * to[j];
    return a + b + c + d;
}
function squares(data, start, to) {
    const size = to.length;
    let [a, b, c, d, j] = [0, 0, 0, 0, 0];
    for (; j + 3 < size; j += 4) {
        const p = data[start + j] - to[j];
        const q = data[start + j + 1] - to[j + 1];
        const r = data[start + j + 2] - to[j + 2];
        const s = data[start + j + 3] - to[j + 3];
        a += p * p;
        b += q * q;
        c += r * r;
        d += s * s;
    }
    for (; j < size; j++)
        a += (data[start + j] - to[j]) ** 2;
    return a + b + c + d;
}
/**
 * How far the vector at a place is, among vectors that lie side by side. One of only zeros has no cosine, and gives `NaN`. The
 * arithmetic is the same wherever a vector lies, so devices agree.
 */
export function distanceTo(q) {
    const metric = q.metric ?? 'l2';
    const to = Float64Array.from(q.to);
    const size = to.length;
    const long = Math.sqrt(to.reduce((n, x) => n + x * x, 0));
    return (data, place) => metric === 'l2'
        ? Math.sqrt(squares(data, place * size, to))
        : metric === 'dot'
            ? -product(data, place * size, to)
            : 1 - product(data, place * size, to) / (lengthsOf(data, size)[place] * long);
}
/** Gives every vector of the right length with its distance. */
function each(parts, q, found) {
    const size = q.to.length;
    const one = distanceTo(q);
    for (const { tile, rows } of parts) {
        const block = tile.blockOf(q.path);
        const packed = block?.size === size ? block : null;
        for (const at of rows) {
            const place = packed ? packed.places[at] : -1;
            let d;
            if (packed && place >= 0)
                d = one(packed.data, place);
            else {
                const cells = tile.cells(q.path, at);
                if (cells?.length !== size)
                    continue;
                d = one(cells, 0);
            }
            if (!Number.isNaN(d))
                found(tile, at, d);
        }
    }
}
export const nearer = (a, b) => a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** The rows a search reads. In a search `to` is the vector, so its last stamp is `until`. */
export const searched = (log, { to: _, until, ...q }) => amongNow(log, q.concept, { ...q, ...(until !== undefined && { to: until }) });
export const checked = (vector) => {
    if (vector.length === 0 || !Array.from(vector).every(Number.isFinite))
        throw new Error('a vector is a list of numbers');
};
/** Every row at most this far away, nearest first. */
export function allWithin(parts, q, most) {
    const out = [];
    each(parts, q, (tile, at, distance) => {
        if (distance <= most)
            out.push({ tile, at, id: tile.ids[at], distance });
    });
    return out.sort(nearer);
}
export function counted(k, measure) {
    const whole = (n) => Number.isSafeInteger(n) && n > 0;
    if (!whole(k))
        throw new Error('k is a whole number above zero');
    if (measure !== undefined && !whole(measure))
        throw new Error('measure is a whole number above zero');
}
/** The `k` nearest rows. */
export function nearestOf(parts, q, k, measure) {
    counted(k, measure);
    const some = measure === undefined ? parts : likely(parts, q, Math.max(measure, k));
    let out = [];
    let worst = Infinity;
    each(some, q, (tile, at, distance) => {
        if (distance > worst)
            return;
        out.push({ tile, at, id: tile.ids[at], distance });
        if (out.length < 2 * k + 64)
            return;
        out = out.sort(nearer).slice(0, k);
        worst = out[k - 1]?.distance ?? Infinity;
    });
    return out.sort(nearer).slice(0, k);
}
const hits = (found) => found.map(({ id, distance }) => ({ id, distance }));
export async function within(log, q) {
    checked(q.to);
    const far = await searchFar(log, q, { distance: q.distance });
    if (far)
        return standing(q, hits(far.found), far.parts);
    const parts = await searched(log, q);
    return standing(q, hits(allWithin(parts, q, q.distance)), parts);
}
/** The `k` nearest here. A nearer one may still arrive, so the answer names what it was read from. */
export async function nearest(log, q) {
    checked(q.to);
    const far = await searchFar(log, q, q);
    if (far)
        return asHeld(hits(far.found), far.parts);
    const parts = await searched(log, q);
    return asHeld(hits(nearestOf(parts, q, q.k, q.measure)), parts);
}
