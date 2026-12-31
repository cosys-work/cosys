/**
 * Search by meaning. An embedding is a record of its own that points at the record it was made from, so
 * it is shared, sealed, redacted and searched as any other. The model is the caller's.
 *
 * @module
 */
import { MADE_FROM } from '../kernel/log.js';
import { amongNow, asHeld, rowsIn, standing, superseded, without, } from './answer.js';
import { searchFar } from './far.js';
import { only } from './table.js';
import { allWithin, checked, nearestOf, } from './vectors.js';
/** The concept of a record that holds the vector of a text in another record. */
export const EMBEDDING = 'embedding@1';
/** The shape that gives this model's vectors a packed column. Spread it into the log's `shapes`. */
export const embeddingShapes = ({ size }) => ({
    [EMBEDDING]: { v: { cells: 'f32', size } },
});
/** Texts sent to the model in one call. */
const AT_ONCE = 64;
async function embedAll({ embed, size, model }, texts, use) {
    const out = [];
    for (let i = 0; i < texts.length; i += AT_ONCE) {
        const some = texts.slice(i, i + AT_ONCE);
        const got = await embed(some, use);
        if (got.length !== some.length)
            throw new Error(`${model} gave ${got.length} vectors for ${some.length} texts`);
        for (const v of got) {
            if (v.length !== size)
                throw new Error(`${model} gave ${v.length} numbers, and ${size} were expected`);
            checked(v);
            out.push(v);
        }
    }
    return out;
}
/**
 * Embeddings for the records of a concept that have none from this model yet. Add them to the log, and
 * call again until it gives none. Made twice, on two devices, they do no harm.
 */
export async function embeddingsFor(log, q) {
    const { embedder, concept } = q;
    const done = new Set();
    for (const [tile, at] of rowsIn(await madeBy(log, embedder, concept)))
        done.add(sourceAt(tile, at));
    const waiting = [];
    let taken = 0;
    for (const [tile, at] of rowsIn(await log.parts([concept]))) {
        if (done.has(tile.ids[at]))
            continue;
        const r = tile.record(at);
        const text = q.textOf(r);
        const texts = (typeof text === 'string' ? [text] : (text ?? [])).filter((t) => t.trim() !== '');
        if (texts.length === 0)
            continue;
        if (taken++ >= (q.most ?? 256))
            break;
        texts.forEach((t, part) => waiting.push({ r, part, text: t }));
    }
    const vectors = await embedAll(embedder, waiting.map((w) => w.text), 'record');
    return waiting.map(({ r, part }, i) => ({
        concept: EMBEDDING,
        // The source's, so that a search by time or by entity is a search of the sources.
        stamp: r.stamp,
        entity: r.entity,
        refs: [{ role: MADE_FROM, target: r.id }],
        body: {
            model: embedder.model,
            of: concept,
            part,
            v: Array.from(vectors[i]),
        },
    }));
}
const makers = new WeakMap();
/** The embeddings of a concept's records by one model. A tile is looked through for both once. */
async function madeBy(log, { model }, concept) {
    const wanted = JSON.stringify([model, concept]);
    return (await log.parts([EMBEDDING])).map((p) => {
        const { tile } = p;
        let all = makers.get(tile);
        if (!all) {
            all = Array.from({ length: tile.count }, (_, at) => JSON.stringify([tile.value('model', at), tile.value('of', at)]));
            makers.set(tile, all);
        }
        const by = all;
        return { ...p, rows: p.rows.filter((at) => by[at] === wanted) };
    });
}
const sources = new WeakMap();
/** The record that a row was made from, or an empty text. */
function sourceAt(tile, at) {
    let all = sources.get(tile);
    if (!all) {
        all = Array.from({ length: tile.count }, (_, i) => {
            const from = tile.refs(i).filter((x) => x.role === MADE_FROM);
            return from.length === 1 ? from[0]?.target : '';
        });
        sources.set(tile, all);
    }
    return all[at];
}
/** Whose embedding a row is: by which model, of which concept, which part of it and of which record. */
const LABEL = {
    name: 'embedding',
    of: (tile, at) => [
        JSON.stringify([tile.value('model', at), tile.value('of', at)]),
        tile.value('part', at),
        sourceAt(tile, at),
    ].join('\n'),
};
/** The nearest embeddings, or all within a distance, among those of records that can be read here and pass the filters. */
async function look(log, { embedder, concept, like: _, until, ...filters }, to, want) {
    const from = await amongNow(log, concept, {
        ...filters,
        ...(until !== undefined && { to: until }),
    });
    const held = new Set();
    for (const [tile, at] of rowsIn(from))
        held.add(tile.ids[at]);
    // An embedding can be corrected too, for one, when it was made from the wrong text.
    const { current, asOf } = filters;
    const now = { ...(current && { current }), ...(asOf !== undefined && { asOf }) };
    const by = `${JSON.stringify([embedder.model, concept])}\n`;
    const far = await searchFar(log, { ...to, ...now }, want, LABEL, (label) => {
        return label.startsWith(by) && held.has(label.slice(label.lastIndexOf('\n') + 1));
    });
    if (far) {
        const near = far.found.map(({ distance, label }) => {
            const [, part, id] = label.split('\n');
            return { id, distance, part: Number(part) };
        });
        return { near, read: [...from, ...far.parts] };
    }
    let made = await madeBy(log, embedder, concept);
    if (asOf !== undefined)
        made = made.map((p) => only(p, (at) => p.tile.stamps[at] <= asOf));
    if (current)
        made = without(made, await superseded(log, EMBEDDING, asOf));
    const parts = made.map((p) => ({
        ...p,
        rows: p.rows.filter((at) => held.has(sourceAt(p.tile, at))),
    }));
    const near = 'distance' in want
        ? allWithin(parts, to, want.distance)
        : nearestOf(parts, to, want.k, want.measure);
    return { near: near.map(found), read: [...from, ...parts] };
}
async function vectorOf(q) {
    const to = typeof q.like === 'string'
        ? (await embedAll(q.embedder, [q.like], 'query'))[0]
        : q.like;
    if (to.length !== q.embedder.size)
        throw new Error(`a vector of ${q.embedder.model} has ${q.embedder.size} numbers`);
    checked(to);
    return { concept: EMBEDDING, path: 'v', to, metric: q.embedder.metric ?? 'cosine' };
}
const found = (c) => ({
    id: sourceAt(c.tile, c.at),
    distance: c.distance,
    part: c.tile.value('part', c.at),
});
/** The `k` records most like it. A nearer one may still arrive. */
export async function similar(log, q) {
    const to = await vectorOf(q);
    // A record with several texts can take several places, so more are asked for until `k` records are named.
    for (let most = q.k;; most *= 4) {
        const { near, read } = await look(log, q, to, {
            k: most,
            ...(q.measure !== undefined && { measure: q.measure }),
        });
        const best = new Map();
        for (const x of near)
            if (!best.has(x.id))
                best.set(x.id, x);
        if (best.size >= q.k || near.length < most)
            return asHeld([...best.values()].slice(0, q.k), read);
    }
}
export async function alike(log, q) {
    const to = await vectorOf(q);
    const { near, read } = await look(log, q, to, { distance: q.distance });
    return standing(q, near, read);
}
