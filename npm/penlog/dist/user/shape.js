/** Where the cells of an array lie among its numbers, the last axis running fastest. @module */
export const cellsOf = (shape) => shape.reduce((n, s) => n * s, 1);
/** For each axis, how far apart two neighbours on it lie. */
export function stridesOf(shape) {
    const out = new Array(shape.length);
    for (let i = shape.length - 1, n = 1; i >= 0; n *= shape[i--])
        out[i] = n;
    return out;
}
/** The place of every cell of `shape`, in order, in an array where the axes lie `strides` apart. */
export function placesOf(shape, strides) {
    const out = new Int32Array(cellsOf(shape));
    let filled = 1;
    for (let i = shape.length - 1; i >= 0; i--) {
        // What is filled so far is repeated for each step along this axis.
        for (let k = 1; k < shape[i]; k++)
            for (let j = 0; j < filled; j++)
                out[k * filled + j] = out[j] + k * strides[i];
        filled *= shape[i];
    }
    return out;
}
/** The part of a box that an array of this size covers when it begins at `start`, or `null` when it covers none. */
export function shared(start, size, box) {
    const out = box.map(([low, high], i) => [
        Math.max(low, start[i]),
        Math.min(high, start[i] + size[i]),
    ]);
    return out.every(([low, high]) => low < high) ? out : null;
}
/** Calls back for each run of neighbouring cells of that part: where it lies in the array, and where in the box. */
export function runsOf(start, size, box, found) {
    const part = shared(start, size, box);
    if (!part)
        return;
    const inArray = stridesOf(size);
    const inBox = stridesOf(box.map(([low, high]) => high - low));
    const spans = part.map(([low, high]) => high - low);
    const length = spans[spans.length - 1];
    const outer = [...spans.slice(0, -1), 1];
    const sources = placesOf(outer, inArray);
    const targets = placesOf(outer, inBox);
    const first = (from, strides) => part.reduce((n, [low], i) => n + (low - from(i)) * strides[i], 0);
    const source = first((i) => start[i], inArray);
    const target = first((i) => box[i][0], inBox);
    for (let i = 0; i < sources.length; i++)
        found(source + sources[i], target + targets[i], length);
}
