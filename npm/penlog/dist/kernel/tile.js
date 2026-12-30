/**
 * A tile: some records of one concept, laid out by column, in bytes that never change and that
 * are named by their SHA-256.
 *
 * A table is an array along one dimension, its key, so a table's tiles are runs of its rows. A
 * concept's *shape* says which fields of the body get a packed column of their own: whole numbers,
 * numbers, text, booleans, bytes that JSON writes as base64 or hex, and fixed-size blocks of cells for a
 * vector or a piece of a larger array.
 * A shape is a hint about layout. A value that does not fit its column stays in the rest of the body, so
 * decoding always gives back the record that was appended, and two devices may use different shapes.
 *
 * @module
 */
import { CBOR } from '@cosys/cbor';
import { bytesToHex, hexToBytes, sha256Bytes } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { canonical } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
/** Kinds of numbers in packed cells, the least byte first as on every device this runs on. */
export const CELLS = {
    f32: Float32Array,
    f64: Float64Array,
    i32: Int32Array,
    i16: Int16Array,
    u8: Uint8Array,
};
/**
 * Records that cannot be laid out as a tile, bytes that are not one, or a tile that the log names and does
 * not hold.
 */
export class TileError extends Error {
    name = 'TileError';
}
const VERSION = 'penlog-tile/2';
/**
 * What a sealed or signed record has in its body besides its links. These are bytes in every tile, whatever
 * the shape says, so that a relay with no shapes stores them as well as their author does.
 */
const ALWAYS = { '@sealed': 'base64', key: 'hex', signature: 'base64' };
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
/** The object that holds the last key of a path, or `null`. */
function parentOf(body, keys) {
    let at = body;
    for (const k of keys.slice(0, -1)) {
        if (!isObj(at) || !Object.hasOwn(at, k))
            return null;
        at = at[k];
    }
    return isObj(at) ? at : null;
}
/** The value at a path of a body, or `undefined`. */
export function valueAt(body, path) {
    const keys = path.split('.');
    const last = keys[keys.length - 1];
    const parent = parentOf(body, keys);
    return parent && Object.hasOwn(parent, last) ? parent[last] : undefined;
}
/** The bytes, or `null` when the text is not the one way to write them. */
export function bytesOfBase64(text) {
    if (typeof text !== 'string' || text.length % 4 !== 0)
        return null;
    // The bits that the last character has to spare are zero.
    if (/=/.test(text.slice(-4)) && !/^(?:.[AQgw]==|..[AEIMQUYcgkosw048]=)$/.test(text.slice(-4)))
        return null;
    try {
        return fromBase64(text);
    }
    catch {
        return null;
    }
}
const bytesOfHex = (text) => typeof text === 'string' && text.length % 2 === 0 && /^[0-9a-f]*$/.test(text)
    ? hexToBytes(text)
    : null;
const BYTES = {
    base64: { read: bytesOfBase64, text: toBase64 },
    hex: { read: bytesOfHex, text: bytesToHex },
};
const isBytes = (type) => type === 'base64' || type === 'hex';
/** The value as its column takes it, or `undefined` when it stays in the rest of the body. */
function taken(type, v) {
    if (isBytes(type))
        return BYTES[type].read(v) ?? undefined;
    return v !== undefined && fits(type, v) ? v : undefined;
}
function fits(type, v) {
    if (type === 'int')
        return Number.isSafeInteger(v);
    if (type === 'real')
        return typeof v === 'number';
    if (type === 'text')
        return typeof v === 'string';
    if (type === 'bool')
        return typeof v === 'boolean';
    if (!Array.isArray(v) || v.length !== type.size)
        return false;
    const packed = CELLS[type.cells].from(v);
    for (let i = 0; i < packed.length; i++)
        if (v[i] !== packed[i])
            return false;
    return true;
}
/** Rows a column holds, one bit each. */
const bit = (bits, i) => ((bits[i >> 3] >> (i & 7)) & 1) === 1;
const packed = (a) => CBOR.Bytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
const texts = (xs) => CBOR.String(JSON.stringify(xs));
const list = (...items) => {
    const out = CBOR.Array();
    for (const x of items)
        out.add(x);
    return out;
};
/** Bytes of any length, one after another, led by where each ends. */
function run(all) {
    const ends = new Uint32Array(all.length);
    let at = 0;
    all.forEach((b, i) => (ends[i] = at += b.length));
    const out = new Uint8Array(at);
    all.forEach((b, i) => out.set(b, ends[i] - b.length));
    return list(packed(ends), CBOR.Bytes(out));
}
const HASH = /^[0-9a-f]{64}$/;
/** Ids: 32 bytes each when all are hashes, and else their text. */
const names = (xs) => xs.every((x) => HASH.test(x)) ? CBOR.Bytes(hexToBytes(xs.join(''))) : texts(xs);
/** Texts that repeat: each once, in the order they are first met, and the place of every one. */
function repeated(xs) {
    const places = new Map();
    const at = Uint32Array.from(xs, (x) => {
        const place = places.get(x) ?? places.size;
        if (place === places.size)
            places.set(x, place);
        return place;
    });
    // One text for all needs no places.
    return list(names([...places.keys()]), places.size > 1 ? packed(at) : CBOR.Bytes(new Uint8Array(0)));
}
/** The name of a tile: the SHA-256 of its bytes, in hex. */
export const tileId = (bytes) => bytesToHex(sha256Bytes(bytes));
/** A record's body nests at most this many lists and objects in one another. */
export const MOST_DEEP = 100;
/** Half of a character that UTF-16 writes in two units, without the other half. UTF-8 cannot hold it. */
const HALF = /\p{Surrogate}/u;
const isWhole = (s) => typeof s === 'string' && !HALF.test(s);
function isPlain(x, left) {
    if (typeof x === 'number')
        return Number.isFinite(x);
    if (typeof x !== 'object' || x === null)
        return true;
    if (left === 0)
        return false;
    for (const y of Array.isArray(x) ? x : Object.values(x))
        if (!isPlain(y, left - 1))
            return false;
    return true;
}
/** Whether all text in a value, its keys too, is in whole characters. The value is one `unfit` passed. */
export const hasWholeText = (x) => typeof x === 'string'
    ? isWhole(x)
    : typeof x !== 'object' ||
        x === null ||
        (Array.isArray(x)
            ? x.every(hasWholeText)
            : Object.entries(x).every(([k, v]) => isWhole(k) && hasWholeText(v)));
/**
 * Why a record cannot be kept, or `null`. A tile can come from anyone, and what is refused here would
 * otherwise throw where nothing expects it: half a character in a key, or a body too deep to walk.
 */
export function unfit(r) {
    const { id, concept, author, stamp, entity, refs, body } = r;
    if (![id, concept, author, entity, ...refs.flatMap((x) => [x.role, x.target])].every(isWhole))
        return 'a record names its id, concept, author, entity and refs in whole characters';
    if (!Number.isSafeInteger(stamp))
        return `${id}: a stamp is a whole number`;
    if (body === undefined)
        return `${id}: a record has a body`;
    return isPlain(body, MOST_DEEP)
        ? null
        : `${id}: a body holds finite numbers, and nests at most ${MOST_DEEP} deep`;
}
/** One record's text: keys in order, so equal records are equal text on every engine and device. */
export const textOf = (r) => {
    const { id, concept, author, stamp, entity, refs, body } = r;
    const why = unfit(r);
    if (why !== null)
        throw new TileError(why);
    return canonicalJson({
        id,
        concept,
        author,
        stamp,
        entity,
        refs: refs.map(({ role, target }) => ({ role, target })),
        body,
    });
};
/** The kernel's own copy of a record, with its keys in order. */
export const normal = (r) => JSON.parse(textOf(r));
/**
 * A body's own copy with its keys in order, as `normal` makes it but without the text in between. `undefined` for one that
 * holds more than plain JSON does, such as a date or a hole in a list: only `normal` says what becomes of that.
 */
export function plainCopy(x, left = MOST_DEEP) {
    if (typeof x === 'string' || typeof x === 'boolean' || x === null)
        return x;
    // JSON has no negative zero.
    if (typeof x === 'number')
        return Number.isFinite(x) ? x + 0 : undefined;
    if (typeof x !== 'object' || left === 0 || 'toJSON' in x)
        return undefined;
    if (Array.isArray(x)) {
        const out = [];
        for (const y of x) {
            const copy = plainCopy(y, left - 1);
            if (copy === undefined)
                return undefined;
            out.push(copy);
        }
        return out;
    }
    if (Object.getPrototypeOf(x) !== Object.prototype)
        return undefined;
    const out = {};
    for (const k of Object.keys(x).sort()) {
        const copy = k === '__proto__' ? undefined : plainCopy(x[k], left - 1);
        if (copy === undefined)
            return undefined;
        out[k] = copy;
    }
    return out;
}
/** Packs records of one concept, in canonical order: the same set and shape give the same bytes. */
export const encodeTile = (records, shape = {}) => packTile(records.map(normal), shape);
/** `encodeTile` for copies that `normal` made for this call alone: it takes them apart. */
export function packTile(copies, shape) {
    const rows = copies.sort(canonical);
    const concept = rows[0]?.concept;
    if (concept === undefined || rows.some((r) => r.concept !== concept))
        throw new TileError('a tile holds records of one concept');
    const columns = CBOR.Array();
    const all = { ...ALWAYS, ...shape };
    for (const path of Object.keys(all).sort()) {
        const type = all[path];
        const keys = path.split('.');
        const last = keys[keys.length - 1];
        const bits = new Uint8Array(Math.ceil(rows.length / 8));
        const values = [];
        rows.forEach((r, i) => {
            const v = taken(type, valueAt(r.body, path));
            if (v === undefined)
                return;
            bits[i >> 3] = bits[i >> 3] | (1 << (i & 7));
            values.push(v);
            delete parentOf(r.body, keys)[last];
        });
        if (values.length === 0)
            continue;
        const column = CBOR.Array().add(CBOR.String(path)).add(CBOR.Bytes(bits));
        if (typeof type === 'object') {
            const cells = new CELLS[type.cells](values.length * type.size);
            values.forEach((v, i) => cells.set(v, i * type.size));
            column.add(CBOR.String(type.cells)).add(CBOR.Int(type.size)).add(packed(cells));
        }
        else {
            column
                .add(CBOR.String(type))
                .add(CBOR.Int(1))
                .add(type === 'int' || type === 'real'
                ? packed(Float64Array.from(values))
                : isBytes(type)
                    ? run(values)
                    : texts(values));
        }
        columns.add(column);
    }
    const refs = rows.flatMap((r) => r.refs);
    let end = 0;
    const bytes = list(CBOR.String(VERSION), CBOR.String(concept), CBOR.Int(rows.length), packed(Float64Array.from(rows, (r) => r.stamp)), names(rows.map((r) => r.id)), repeated(rows.map((r) => r.author)), repeated(rows.map((r) => r.entity)), list(packed(Uint32Array.from(rows, (r) => (end += r.refs.length))), repeated(refs.map((x) => x.role)), names(refs.map((x) => x.target))), columns, texts(rows.map((r) => r.body))).encode();
    return { id: tileId(bytes), bytes };
}
/**
 * About how many bytes a record takes in a tile, given the length of its text. Hashes and sealed content take
 * less there than as text.
 */
export function sizeIn(text, r) {
    const body = isObj(r.body) ? r.body : {};
    let saved = 64;
    for (const [path, type] of Object.entries(ALWAYS)) {
        const v = Object.hasOwn(body, path) ? body[path] : undefined;
        if (typeof v === 'string')
            saved += type === 'hex' ? v.length >> 1 : v.length >> 2;
    }
    return Math.max(text - saved, 1);
}
/** A decoded tile. Its columns are read in place, and a whole record is built only when asked for. */
export class Tile {
    id;
    concept;
    stamps;
    ids;
    authors;
    entities;
    links;
    columns;
    rest;
    bodies = null;
    constructor(id, concept, stamps, ids, authors, entities, links, columns, rest) {
        this.id = id;
        this.concept = concept;
        this.stamps = stamps;
        this.ids = ids;
        this.authors = authors;
        this.entities = entities;
        this.links = links;
        this.columns = columns;
        this.rest = rest;
    }
    get count() {
        return this.ids.length;
    }
    restOf(at) {
        if (this.bodies === null) {
            let bodies;
            try {
                bodies = JSON.parse(this.rest);
            }
            catch {
                bodies = null;
            }
            if (!Array.isArray(bodies) || bodies.length !== this.count)
                throw new TileError('a tile has one body for each record');
            // Before anything walks them, since a body nested deep enough would end the program's stack.
            if (!isPlain(bodies, MOST_DEEP + 1))
                throw new TileError('a tile holds a body that is not fit');
            this.bodies = bodies;
        }
        return this.bodies[at];
    }
    /**
     * The value at a path of one record's body, or `undefined`. The record's own fields are `@id`,
     * `@author`, `@stamp` and `@entity`.
     */
    value(path, at) {
        if (path === '@stamp')
            return this.stamps[at];
        if (path === '@id')
            return this.ids[at];
        if (path === '@entity')
            return this.entities[at];
        if (path === '@author')
            return this.authors[at];
        const column = this.columns.get(path);
        const place = column ? column.places[at] : -1;
        if (column && place >= 0)
            return column.value(place);
        // When a column lies inside this path the body has to be put together first.
        const inside = `${path}.`;
        for (const p of this.columns.keys())
            if (p.startsWith(inside))
                return valueAt(this.body(at), path);
        return valueAt(this.restOf(at), path);
    }
    /** The packed blocks at a path, one after another, and each row's place among them or -1. */
    blockOf(path) {
        const column = this.columns.get(path);
        return column?.blocks ? { places: column.places, ...column.blocks } : null;
    }
    /** The cells at a path, read in place where they have a column; `null` if they are not numbers. */
    cells(path, at) {
        const column = this.columns.get(path);
        const place = column ? column.places[at] : -1;
        if (column?.blocks && place >= 0)
            return blockAt(column.blocks, place);
        const v = this.value(path, at);
        return Array.isArray(v) && v.every((x) => typeof x === 'number') ? v : null;
    }
    /** The bytes at a path, read in place, or `null` when the row has no bytes in a column there. */
    bytes(path, at) {
        const column = this.columns.get(path);
        const place = column ? column.places[at] : -1;
        return column?.bytes && place >= 0 ? column.bytes(place) : null;
    }
    body(at) {
        const rest = this.restOf(at);
        const own = [...this.columns.values()].filter((c) => c.places[at] >= 0);
        if (own.length === 0)
            return structuredClone(rest);
        // Two shapes of one record give one spelling, so its keys go back in order.
        if (isObj(rest) && own.every((c) => !c.path.includes('.'))) {
            const all = Object.entries(rest).map(([k, v]) => [
                k,
                typeof v === 'object' ? structuredClone(v) : v,
            ]);
            for (const c of own) {
                if (Object.hasOwn(rest, c.path))
                    throw new TileError(`two values for ${c.path}`);
                all.push([c.path, c.value(c.places[at])]);
            }
            return Object.fromEntries(all.sort(([a], [b]) => (a < b ? -1 : 1)));
        }
        const body = structuredClone(rest);
        for (const c of own) {
            const keys = c.path.split('.');
            const parent = parentOf(body, keys);
            if (!parent)
                throw new TileError(`no place for ${c.path}`);
            Object.defineProperty(parent, keys[keys.length - 1], {
                value: c.value(c.places[at]),
                enumerable: true,
                configurable: true,
                writable: true,
            });
        }
        return JSON.parse(canonicalJson(body));
    }
    refs(at) {
        const { ends, roles, targets } = this.links;
        const out = [];
        for (let i = at === 0 ? 0 : ends[at - 1]; i < ends[at]; i++)
            out.push({ role: roles[i], target: targets[i] });
        return out;
    }
    /** One record; `bodiless` leaves its body out, as `null`. */
    record(at, bodiless = false) {
        return {
            id: this.ids[at],
            concept: this.concept,
            author: this.authors[at],
            stamp: this.stamps[at],
            entity: this.entities[at],
            refs: this.refs(at),
            body: bodiless ? null : this.body(at),
        };
    }
}
const blockAt = ({ size, data }, place) => data.subarray(place * size, (place + 1) * size);
const partsOf = (item, count) => {
    const parts = item.toArray();
    if (parts.length !== count)
        throw new TileError(`a part of a tile has not its ${count} parts`);
    return parts;
};
/** `n` texts, or as many as there are. */
function readTexts(item, n) {
    const xs = JSON.parse(item.getString());
    if (!Array.isArray(xs) || xs.length !== (n ?? xs.length) || xs.some((s) => typeof s !== 'string'))
        throw new TileError('a tile has one id, author, entity and body for each record');
    return xs;
}
function readNames(item, n) {
    if (!(item instanceof CBOR.Bytes))
        return readTexts(item, n);
    const bytes = item.getBytes();
    if (bytes.length !== (n ?? Math.floor(bytes.length / 32)) * 32)
        throw new TileError('a tile has one id for each record');
    const all = bytesToHex(bytes);
    return Array.from({ length: bytes.length / 32 }, (_, i) => all.slice(i * 64, (i + 1) * 64));
}
function readRepeated(item, n) {
    const [once, at] = partsOf(item, 2);
    const xs = readNames(once);
    const places = xs.length > 1 ? whole(at.getBytes(), n) : new Uint32Array(n);
    if (xs.length <= 1 && at.getBytes().length > 0)
        throw new TileError('one text needs no places');
    return Array.from(places, (place) => {
        const x = xs[place];
        if (x === undefined)
            throw new TileError('a place holds no text');
        return x;
    });
}
function whole(bytes, count) {
    if (bytes.byteLength !== count * 4)
        throw new TileError('a packed column has the wrong length');
    return new Uint32Array(bytes.slice().buffer);
}
/** Where each of `n` runs ends. None ends before the one ahead of it, and the last ends at `last`. */
function readEnds(item, n, last) {
    const ends = whole(item.getBytes(), n);
    if ((ends[n - 1] ?? 0) !== last || ends.some((x, i) => i > 0 && x < ends[i - 1]))
        throw new TileError('the runs of a column do not follow one another');
    return ends;
}
function readLinks(item, n) {
    const [ends, roles, targets] = partsOf(item, 3);
    const all = readNames(targets);
    return {
        ends: readEnds(ends, n, all.length),
        roles: readRepeated(roles, all.length),
        targets: all,
    };
}
function numbers(kind, bytes, count) {
    const make = CELLS[kind];
    if (bytes.byteLength !== count * make.BYTES_PER_ELEMENT)
        throw new TileError('a packed column has the wrong length');
    // Copied, so the numbers are aligned whatever the bytes were cut from.
    return new make(bytes.slice().buffer);
}
function decodeColumn(item, n) {
    const [path, bits, kind, size, data] = partsOf(item, 5);
    const present = bits.getBytes();
    if (present.length !== Math.ceil(n / 8))
        throw new TileError('a column marks every record');
    const places = new Int32Array(n).fill(-1);
    let held = 0;
    for (let i = 0; i < n; i++)
        if (bit(present, i))
            places[i] = held++;
    const type = kind.getString();
    const width = size.getUint32();
    const base = { path: path.getString(), places };
    if (Object.hasOwn(CELLS, type)) {
        const blocks = {
            size: width,
            data: numbers(type, data.getBytes(), held * width),
        };
        return { ...base, blocks, value: (place) => [...blockAt(blocks, place)] };
    }
    if (isBytes(type)) {
        const [last, run] = partsOf(data, 2);
        const all = run.getBytes();
        const ends = readEnds(last, held, all.length);
        const bytes = (place) => all.subarray(place === 0 ? 0 : ends[place - 1], ends[place]);
        return { ...base, bytes, value: (place) => BYTES[type].text(bytes(place)) };
    }
    if (type === 'int' || type === 'real') {
        const xs = numbers('f64', data.getBytes(), held);
        return { ...base, value: (place) => xs[place] };
    }
    const values = JSON.parse(data.getString());
    const want = type === 'text' ? 'string' : type === 'bool' ? 'boolean' : null;
    if (!want ||
        !Array.isArray(values) ||
        values.length !== held ||
        values.some((v) => typeof v !== want))
        throw new TileError(`a column of ${type} does not hold what it says`);
    return { ...base, value: (place) => values[place] };
}
/** Reads a tile. Anything that is not one, or was altered since it was named, is a `TileError`. */
export function decodeTile(bytes, expected) {
    const id = tileId(bytes);
    if (expected !== undefined && id !== expected)
        throw new TileError(`the bytes named ${expected} are ${id}`);
    try {
        const parts = CBOR.decode(bytes).toArray();
        if (parts.length !== 10 || parts[0]?.getString() !== VERSION)
            throw new TileError(`not a ${VERSION}`);
        const part = (i) => parts[i];
        const n = part(2).getUint32();
        const ids = readNames(part(4), n);
        if (n === 0 || new Set(ids).size !== n)
            throw new TileError('a tile holds each record once');
        const all = part(8).toArray().map((c) => decodeColumn(c, n));
        const columns = new Map(all.map((c) => [c.path, c]));
        if (columns.size < all.length)
            throw new TileError('a tile has one column for each path');
        return new Tile(id, part(1).getString(), numbers('f64', part(3).getBytes(), n), ids, readRepeated(part(5), n), readRepeated(part(6), n), readLinks(part(7), n), columns, part(9).getString());
    }
    catch (e) {
        if (e instanceof TileError)
            throw e;
        throw new TileError(`not a ${VERSION}: ${e.message}`);
    }
}
