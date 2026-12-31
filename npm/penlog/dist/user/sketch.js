/**
 * A quick guess at which vectors are near, so that only those are measured. Each vector is turned by a
 * fixed rotation and kept as one bit for each number: on which side of its tile's middle it lies. With
 * a few numbers beside the bits, that is enough to estimate a distance (RaBitQ, Gao and Long 2024).
 *
 * A sketch belongs to one tile and is made from nothing else, so it never goes stale, needs no
 * training, and is let go of with the tile when a record in it is redacted.
 *
 * @module
 */
/** Signs that never change, since every sketch and every question must be turned alike. */
const flips = (wide, seed) => {
    let s = seed;
    return Float64Array.from({ length: wide }, () => {
        s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9;
        return ((s ^ (s >>> 13)) >>> 7) & 1 ? 1 : -1;
    });
};
const turns = new Map();
/** Turns a vector in place: distances stay as they are, and every number comes to hold a share of all. */
function turn(x) {
    const n = x.length;
    let by = turns.get(n);
    if (!by)
        turns.set(n, (by = [flips(n, 0x51ed270b), flips(n, 0x1b873593)]));
    for (const signs of by) {
        for (let i = 0; i < n; i++)
            x[i] = x[i] * signs[i];
        for (let half = 1; half < n; half *= 2)
            for (let i = 0; i < n; i += 2 * half)
                for (let j = i; j < i + half; j++) {
                    const a = x[j];
                    const b = x[j + half];
                    x[j] = a + b;
                    x[j + half] = a - b;
                }
    }
    // Each of the two passes made it longer by the root of `n`.
    for (let i = 0; i < n; i++)
        x[i] = x[i] / n;
}
export const widthOf = (size) => Math.max(8, 2 ** Math.ceil(Math.log2(size)));
export function sketchOf(data, size) {
    const wide = widthOf(size);
    const count = data.length / size;
    const turned = new Float64Array(count * wide);
    const middle = new Float64Array(wide);
    for (let i = 0; i < count; i++) {
        const x = turned.subarray(i * wide, (i + 1) * wide);
        for (let j = 0; j < size; j++)
            x[j] = data[i * size + j];
        turn(x);
        for (let j = 0; j < wide; j++)
            middle[j] = middle[j] + x[j] / count;
    }
    const out = {
        wide,
        middle,
        square: middle.reduce((t, m) => t + m * m, 0),
        bits: new Uint8Array((count * wide) / 8),
        signs: new Float64Array(count),
        scale: new Float64Array(count),
        away: new Float64Array(count),
        along: new Float64Array(count),
        length: new Float64Array(count),
    };
    for (let i = 0; i < count; i++) {
        let [signs, away, sizes, along, length] = [0, 0, 0, 0, 0];
        for (let j = 0; j < wide; j++) {
            const x = turned[i * wide + j];
            const m = middle[j];
            const d = x - m;
            if (d > 0) {
                const at = (i * wide + j) >> 3;
                out.bits[at] = out.bits[at] | (1 << (j & 7));
                signs += m;
            }
            else
                signs -= m;
            away += d * d;
            sizes += Math.abs(d);
            along += x * m;
            length += x * x;
        }
        out.signs[i] = signs;
        out.scale[i] = sizes > 0 ? away / sizes : 0;
        out.away[i] = away;
        out.along[i] = along;
        out.length[i] = Math.sqrt(length);
    }
    return out;
}
export function askedOf(q) {
    const size = q.to.length;
    const to = new Float64Array(widthOf(size));
    for (let j = 0; j < size; j++)
        to[j] = q.to[j];
    turn(to);
    const sums = new Float64Array((to.length / 8) * 256);
    for (let b = 0; b < to.length / 8; b++)
        for (let pattern = 0; pattern < 256; pattern++) {
            let sum = 0;
            for (let j = 0; j < 8; j++)
                sum += (pattern >> j) & 1 ? to[b * 8 + j] : -to[b * 8 + j];
            sums[b * 256 + pattern] = sum;
        }
    return { size, metric: q.metric ?? 'l2', to, square: to.reduce((t, x) => t + x * x, 0), sums };
}
/** Rounding moves a bound by far less than this share of the numbers it is made of. */
const SLACK = 1e-9;
/** How far the vectors of a sketch are, without the vectors. One of only zeros has no cosine, and gives `NaN`. */
export function measuredBy(s, { metric, to, square, sums }) {
    const { wide, middle, bits } = s;
    const bytes = wide / 8;
    let across = 0;
    for (let j = 0; j < wide; j++)
        across += to[j] * middle[j];
    const far = Math.max(0, square + s.square - 2 * across);
    const long = Math.sqrt(square);
    /** The product of the vector's signs with the way from the middle to the question. */
    const signed = (i) => {
        let sum = 0;
        for (let b = 0, p = i * bytes; b < bytes; b++, p++)
            sum += sums[b * 256 + bits[p]];
        return sum - s.signs[i];
    };
    return {
        guess: (i) => {
            const length = s.length[i];
            if (metric === 'cosine' && length === 0)
                return NaN;
            const product = signed(i) * s.scale[i];
            if (metric === 'l2')
                return s.away[i] + far - 2 * product;
            const guess = -(product + s.along[i] + across - s.square);
            return metric === 'cosine' ? guess / length : guess;
        },
        least: (i) => {
            const length = s.length[i];
            if (metric === 'cosine' && (length === 0 || long === 0))
                return NaN;
            const away = s.away[i];
            const scale = s.scale[i];
            // Along the signs both ways are known. Across them only their lengths are, and at most they agree.
            const sum = signed(i);
            const known = scale > 0 ? away / scale : 0;
            const rest = Math.max(0, away - (known * known) / wide);
            const other = Math.max(0, far - (sum * sum) / wide);
            const most = (known * sum) / wide + Math.sqrt(rest * other);
            const slack = SLACK * (away + far + square + s.square + length * length);
            if (metric === 'l2')
                return Math.sqrt(Math.max(0, away + far - 2 * most - slack));
            const product = most + s.along[i] + across - s.square + slack;
            return metric === 'cosine' ? 1 - product / (length * long) : -product;
        },
    };
}
const kept = new WeakMap();
/**
 * The parts with only the rows that look nearest, about `most` of them. A row whose vector is not packed
 * has no sketch, so it is always among them.
 */
export function likely(parts, q, most) {
    if (parts.reduce((n, p) => n + p.rows.length, 0) <= most)
        return [...parts];
    const asked = askedOf(q);
    const { size } = asked;
    const always = [];
    let near = [];
    let worst = Infinity;
    const nearest = (a, b) => a.guess - b.guess;
    for (const { tile, rows } of parts) {
        const block = tile.blockOf(q.path);
        if (block?.size !== size) {
            for (const at of rows)
                always.push([tile, at]);
            continue;
        }
        let s = kept.get(block.data);
        if (!s)
            kept.set(block.data, (s = sketchOf(block.data, size)));
        const guessOf = measuredBy(s, asked).guess;
        for (const at of rows) {
            const i = block.places[at];
            if (i < 0) {
                always.push([tile, at]);
                continue;
            }
            const guess = guessOf(i);
            if (!(guess <= worst))
                continue;
            near.push({ tile, at, guess });
            if (near.length < 2 * most + 256)
                continue;
            near = near.sort(nearest).slice(0, most);
            worst = near[most - 1]?.guess ?? Infinity;
        }
    }
    const chosen = new Map();
    const add = (tile, at) => {
        const rows = chosen.get(tile);
        if (rows)
            rows.push(at);
        else
            chosen.set(tile, [at]);
    };
    for (const [tile, at] of always)
        add(tile, at);
    for (const { tile, at } of near.sort(nearest).slice(0, most))
        add(tile, at);
    return [...chosen].map(([tile, rows]) => ({ tile, rows }));
}
