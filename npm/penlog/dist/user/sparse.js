/**
 * Blocks of an array that hold few cells. A record lists the places it knows and their numbers, where the list of all
 * numbers would stand.
 *
 * @module
 */
import { cellsOf, stridesOf } from './shape.js';
/** The cells of an array that are known, or that are not `rest`. */
export function sparse({ data }, rest) {
    const at = [];
    data.forEach((x, i) => {
        if (Number.isNaN(x) && rest !== undefined)
            throw new Error('a cell that is not known cannot be told from the rest');
        if (!Number.isNaN(x) && x !== rest)
            at.push(i);
    });
    const v = at.map((i) => data[i]);
    return rest === undefined ? { at, v } : { at, v, rest };
}
/** The block of a record when it holds few cells, and `null` when what it holds is something else. */
export function sparseAt(tile, path, row, sizes) {
    const at = tile.cells(`${path}.at`, row);
    const v = at && tile.cells(`${path}.v`, row);
    const other = tile.value(`${path}.rest`, row);
    if (!v || v.length !== at.length || (other !== undefined && typeof other !== 'number'))
        return null;
    const cells = cellsOf(sizes);
    for (let i = 0; i < at.length; i++) {
        const place = at[i];
        if (!Number.isSafeInteger(place) ||
            place >= cells ||
            place <= (i > 0 ? at[i - 1] : -1))
            return null;
    }
    const rest = other;
    return {
        at,
        v,
        rest,
        inside: (start, part) => {
            const shape = part.map(([low, high]) => high - low);
            const strides = stridesOf(shape);
            const inBlock = stridesOf(sizes);
            const out = new Float64Array(cellsOf(shape)).fill(rest ?? NaN);
            cells: for (let i = 0; i < at.length; i++) {
                let left = at[i];
                let to = 0;
                for (let a = 0; a < sizes.length; a++) {
                    const by = inBlock[a];
                    const step = Math.floor(left / by);
                    left -= step * by;
                    const place = step + start[a] - part[a][0];
                    if (place < 0 || place >= shape[a])
                        continue cells;
                    to += place * strides[a];
                }
                out[to] = v[i];
            }
            return out;
        },
    };
}
