/**
 * Which values a tile may hold, in a few bytes for each: a Bloom filter. A search reads it before the
 * tile, and leaves out a tile that cannot match. It can say yes wrongly, and never no.
 *
 * @module
 */
const isPlain = (x) => typeof x !== 'object' || x === null;
/**
 * The clues in a body, or in a pattern to look for. Those of a pattern are all among those of any body
 * that holds it. Keys that a path could be misread by give none.
 */
export function cluesOf(value) {
    return walk(value, '', Infinity, () => undefined);
}
/** The clues in a value. A list of more than `most` items gives none and is named to `long` instead. */
function walk(value, path, most, long) {
    if (isPlain(value))
        return path ? [{ path, value, item: false }] : [];
    if (Array.isArray(value)) {
        if (value.length > most) {
            if (path)
                long(path);
            return [];
        }
        return path
            ? value.filter(isPlain).map((x) => ({ path, value: x, item: true }))
            : [];
    }
    return Object.entries(value).flatMap(([k, v]) => k.includes('.') || k.startsWith('@') ? [] : walk(v, path ? `${path}.${k}` : k, most, long));
}
const BITS = 10;
const HASHES = 7;
/** A list this long, such as a vector, is not noted item by item. */
const LONG = 64;
const textOf = ({ path, value, item }) => JSON.stringify([path, item, value]);
const unnoted = (path) => JSON.stringify([path]);
/** Two hashes of a text (FNV-1a, then mixed), from which the places are made. */
function hashesOf(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++)
        h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
    const mixed = (seed) => {
        let x = h ^ seed;
        x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
        x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
        return (x ^ (x >>> 16)) >>> 0;
    };
    return [mixed(0), (mixed(0x9e3779b9) | 1) >>> 0];
}
/** A filter over these bodies. */
export function filterOf(bodies) {
    const texts = new Set();
    const long = (path) => texts.add(unnoted(path));
    for (const body of bodies)
        for (const c of walk(body, '', LONG, long))
            texts.add(textOf(c));
    const out = new Uint8Array(Math.ceil((texts.size * BITS) / 8) + 1);
    const size = out.length * 8;
    for (const text of texts) {
        const [a, b] = hashesOf(text);
        for (let i = 0; i < HASHES; i++) {
            const at = (a + i * b) % size;
            out[at >> 3] = out[at >> 3] | (1 << (at & 7));
        }
    }
    return out;
}
/** Whether a tile with this filter may have a record with all of these. */
export function mayMatch(filter, clues) {
    const size = filter.length * 8;
    const has = (text) => {
        const [a, b] = hashesOf(text);
        for (let i = 0; i < HASHES; i++) {
            const at = (a + i * b) % size;
            if (((filter[at >> 3] >> (at & 7)) & 1) === 0)
                return false;
        }
        return true;
    };
    return clues.every((c) => has(textOf(c)) || (c.item && has(unnoted(c.path))));
}
