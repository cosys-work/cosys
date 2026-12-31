/**
 * Large blocks of an array, such as a raster tile. Its numbers lie beside the log in encrypted pieces, as a file's do, and
 * the record's body holds what finds and opens them. They are laid out in chunks, each a small block of its own, so a
 * part of the block is read with the pieces it touches and no others.
 *
 * @module
 */
import { CELLS } from '../kernel/tile.js';
import { fileBytes, isFile, PIECE, putFile } from './files.js';
import { cellsOf, runsOf, shared } from './shape.js';
const TYPE = 'application/x-penlog-cells';
/** Cells in a chunk, at most. In a raster tile that is 256 by 256. */
const CHUNK = 1 << 16;
/** Pieces asked for at once. */
const AT_ONCE = 8;
const isShape = (x) => Array.isArray(x) && x.length > 0 && x.every((n) => Number.isSafeInteger(n) && n > 0);
export function isBlock(x) {
    if (!isFile(x))
        return false;
    const { cells, shape, chunk } = x;
    return (typeof cells === 'string' &&
        Object.hasOwn(CELLS, cells) &&
        isShape(shape) &&
        isShape(chunk) &&
        shape.length === chunk.length &&
        x.size === cellsOf(shape) * CELLS[cells].BYTES_PER_ELEMENT);
}
/** The chunks of a block in the order they are stored, each with where it begins and how many cells lie before it. */
function* chunksOf(shape, chunk) {
    const start = shape.map(() => 0);
    let before = 0;
    for (;;) {
        // One at the edge is cut off there.
        const size = chunk.map((n, i) => Math.min(n, shape[i] - start[i]));
        yield { start: [...start], size, before };
        before += cellsOf(size);
        let axis = shape.length - 1;
        while (axis >= 0) {
            start[axis] = start[axis] + chunk[axis];
            if (start[axis] < shape[axis])
                break;
            start[axis--] = 0;
        }
        if (axis < 0)
            return;
    }
}
/** Halves the longest axis until a chunk is small enough. */
function chunkOf(shape) {
    const out = [...shape];
    while (cellsOf(out) > CHUNK) {
        const longest = out.indexOf(Math.max(...out));
        out[longest] = Math.ceil(out[longest] / 2);
    }
    return out;
}
const holds = (kind, data) => {
    const one = new CELLS[kind](1);
    for (let i = 0; i < data.length; i++) {
        one[0] = data[i];
        if (!Object.is(one[0], data[i]))
            return false;
    }
    return true;
};
/** Keeps a block's pieces. Append a record with the answer in its body once this has returned. */
export async function putBlock(to, o) {
    const { shape, data } = o;
    const chunk = o.chunk ?? chunkOf(shape);
    if (!isShape(shape) || !isShape(chunk) || chunk.length !== shape.length)
        throw new Error('a shape is a whole number above zero for each axis');
    if (data.length !== cellsOf(shape))
        throw new Error('an array has one number for each cell of its shape');
    const kinds = o.cells ? [o.cells] : ['u8', 'i16', 'i32', 'f32', 'f64'];
    const cells = kinds.find((kind) => holds(kind, data));
    if (!cells)
        throw new Error(`${o.cells} does not hold these numbers exactly`);
    const bytes = function* () {
        for (const { start, size } of chunksOf(shape, chunk)) {
            const part = new CELLS[cells](cellsOf(size));
            const box = start.map((s, i) => [s, s + size[i]]);
            runsOf(shape.map(() => 0), shape, box, (source, target, length) => {
                for (let i = 0; i < length; i++)
                    part[target + i] = data[source + i];
            });
            yield new Uint8Array(part.buffer);
        }
    };
    const file = await putFile(to, bytes(), TYPE);
    return { ...file, cells, shape: [...shape], chunk: [...chunk] };
}
/** The cells of a block inside a box, given in the block's own places from 0, or all of them. Only the pieces they lie in are read. */
export async function blockCells(from, block, box = block.shape.map((n) => [0, n]), options = {}) {
    if (!isBlock(block))
        throw new Error('this is not a block that putBlock gave');
    const { shape } = block;
    if (box.length !== shape.length ||
        !box.every(([a, b], i) => a >= 0 && a < b && b <= shape[i]))
        throw new Error('a box lies in the block, with a low and a high end for each axis');
    const Kind = CELLS[block.cells];
    const width = Kind.BYTES_PER_ELEMENT;
    const chunks = [...chunksOf(shape, block.chunk)]
        .filter(({ start, size }) => shared(start, size, box))
        .map((c) => ({ ...c, at: c.before * width, end: (c.before + cellsOf(c.size)) * width }));
    const names = new Set();
    for (const { at, end } of chunks)
        for (let n = Math.floor(at / PIECE); n * PIECE < end; n++)
            names.add(n);
    const pieces = new Map();
    const all = [...names];
    for (let i = 0; i < all.length; i += AT_ONCE)
        await Promise.all(all.slice(i, i + AT_ONCE).map(async (n) => {
            const part = { start: n * PIECE, end: (n + 1) * PIECE, ...options };
            pieces.set(n, await fileBytes(from, block, part));
        }));
    const out = {
        shape: box.map(([a, b]) => b - a),
        data: new Float64Array(cellsOf(box.map(([a, b]) => b - a))),
    };
    for (const { start, size, at, end } of chunks) {
        const bytes = new Uint8Array(end - at);
        for (let n = Math.floor(at / PIECE); n * PIECE < end; n++) {
            const piece = pieces.get(n);
            const low = Math.max(at, n * PIECE);
            bytes.set(piece.subarray(low - n * PIECE, end - n * PIECE), low - at);
        }
        const cells = new Kind(bytes.buffer);
        runsOf(start, size, box, (source, target, length) => out.data.set(cells.subarray(source, source + length), target));
    }
    return out;
}
