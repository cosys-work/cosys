/**
 * Smaller copies of an array, for looking at much of it at once. Each cell of a copy stands for a few cells of the
 * original, and each of its blocks is a record `made-from` the blocks it was worked out from, so a redaction of one of them
 * takes it along.
 *
 * @module
 */
import { MADE_FROM } from '../kernel/log.js';
import { AbsentBlock, blocksIn, oldOf, slice } from './arrays.js';
import { putBlock } from './blocks.js';
import { cellsOf, stridesOf } from './shape.js';
/** One cell for every `by[0]` by `by[1]` and so on. Unknown cells are passed over, and a cell with no other is unknown. */
export function shrunk(x, by, shown = 'mean') {
    if (by.length !== x.shape.length || !by.every((n) => Number.isSafeInteger(n) && n > 0))
        throw new Error('an array is shrunk by a whole number above zero on each axis');
    const shape = x.shape.map((n, i) => Math.ceil(n / by[i]));
    const strides = stridesOf(shape);
    const data = new Float64Array(cellsOf(shape)).fill(shown === 'mean' ? 0 : NaN);
    const known = new Uint32Array(data.length);
    // Each axis alone says how far it moves the place in the copy.
    const at = x.shape.map(() => 0);
    for (const cell of x.data) {
        const to = at.reduce((n, a, i) => n + Math.floor(a / by[i]) * strides[i], 0);
        if (!Number.isNaN(cell)) {
            const had = data[to];
            if (shown === 'mean')
                data[to] = had + cell;
            else if (known[to] === 0)
                data[to] = cell;
            else if (shown === 'least')
                data[to] = Math.min(had, cell);
            else if (shown === 'greatest')
                data[to] = Math.max(had, cell);
            known[to] = known[to] + 1;
        }
        for (let axis = at.length - 1; axis >= 0; axis--) {
            at[axis] = at[axis] + 1;
            if (at[axis] < x.shape[axis])
                break;
            at[axis] = 0;
        }
    }
    if (shown === 'mean')
        for (let i = 0; i < data.length; i++)
            data[i] = data[i] / known[i];
    return { shape, data };
}
/** Writes at a path. A name that every object already has would lead out of the body, so such a path is refused. */
const inside = (path, value, body) => {
    const keys = path.split('.');
    const last = keys.pop();
    let at = body;
    for (const k of keys) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype')
            throw new Error(`"${path}" cannot be written: "${k}" is a name that every object has`);
        at = (at[k] ??= {});
    }
    if (last === '__proto__')
        throw new Error(`"${path}" cannot be written: "${last}" is a name that every object has`);
    at[last] = value;
};
/**
 * The blocks of a copy that are not there yet, or that were made from other blocks than are current now. Those replace
 * the ones before. Append what it gives, and ask again when the original has grown. A copy of a copy is made the same way.
 */
export async function smaller(log, from, o) {
    const { to, by } = o;
    if (to.axes.length !== from.axes.length || by.length !== from.axes.length)
        throw new Error('a copy has the axes of the original');
    const now = { ...from, current: true };
    const old = await oldOf(log, now);
    /** The blocks of the copy that something lies in. */
    const wanted = new Map();
    for (const { tile, rows } of await log.parts([from.concept]))
        for (const at of rows) {
            const start = from.axes.map((x) => tile.value(x.path, at));
            if (!start.every((x) => Number.isSafeInteger(x)))
                continue;
            const ends = start.map((s, i) => {
                const step = by[i] * to.axes[i].size;
                const last = s + from.axes[i].size - 1;
                return [Math.floor(s / step), Math.floor(last / step) + 1];
            });
            const spans = ends.map(([a, b]) => b - a);
            for (let n = 0; n < cellsOf(spans); n++) {
                let left = n;
                const block = [...spans].map(() => 0);
                for (let i = spans.length - 1; i >= 0; i--) {
                    const span = spans[i];
                    block[i] = ends[i][0] + (left % span);
                    left = Math.floor(left / span);
                }
                wanted.set(block.join(), block);
            }
        }
    const made = await copiesIn(log, to);
    const out = [];
    // By their places, and not as their records happened to come.
    const inOrder = [...wanted.values()].sort((a, b) => a.map((n, i) => n - b[i]).find((d) => d !== 0) ?? 0);
    for (const block of inOrder) {
        const start = block.map((n, i) => n * to.axes[i].size);
        const box = start.map((s, i) => {
            const [step, { size }] = [by[i], to.axes[i]];
            return [s * step, (s + size) * step];
        });
        const sources = (await sourcesIn(log, now, box, old)).join();
        if (sources === '')
            continue;
        const before = made.get(start.join()) ?? [];
        if (before.some((x) => x.sources === sources))
            continue;
        const { value } = await slice(log, now, box);
        if (value.absent.length > 0)
            throw new AbsentBlock(value.absent[0]);
        const { data, shape } = shrunk(value, by, o.shown);
        const body = {};
        to.axes.forEach((x, i) => inside(x.path, start[i], body));
        inside(to.cells, await putBlock(o.pieces, { shape, data }), body);
        out.push({
            concept: to.concept,
            stamp: o.stamp,
            entity: o.entity,
            refs: [
                ...sources.split(',').map((target) => ({ role: MADE_FROM, target })),
                ...before.map((x) => ({ role: 'supersedes', target: x.id })),
            ],
            body: body,
        });
    }
    return out;
}
/** The current blocks of a copy by where they begin, each with what it was made from. */
async function copiesIn(log, to) {
    const old = await oldOf(log, { ...to, current: true });
    const out = new Map();
    for (const { tile, rows } of await log.parts([to.concept]))
        for (const at of rows) {
            const id = tile.ids[at];
            if (old.has(id))
                continue;
            const start = to.axes.map((x) => tile.value(x.path, at)).join();
            const from = tile.refs(at).filter((x) => x.role === MADE_FROM);
            const copy = {
                id,
                sources: from
                    .map((x) => x.target)
                    .sort()
                    .join(),
            };
            out.set(start, [...(out.get(start) ?? []), copy]);
        }
    return out;
}
async function sourcesIn(log, grid, box, old) {
    const { blocks, absent } = await blocksIn(log, grid, box, old);
    return [...blocks.map((x) => x.id), ...absent].sort();
}
