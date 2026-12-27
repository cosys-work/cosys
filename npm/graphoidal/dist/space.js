import { Algebra } from '@cosys/func';
const time = Algebra.group(0n, (a, b) => a + b, (a) => -a);
const axes = {
    x: Algebra.sum,
    y: Algebra.sum,
    z: Algebra.sum,
    t: time,
};
/** Moves by a point, as a group: moves combine, staying put is empty, and each has a way back. */
export const translation = {
    ...Algebra.struct(axes),
    inverse: ({ x, y, z, t }) => ({
        x: axes.x.inverse(x),
        y: axes.y.inverse(y),
        z: axes.z.inverse(z),
        t: axes.t.inverse(t),
    }),
};
/** Makes a {@link Point}. Height and time are 0 unless given. */
export const point = (x, y, z = 0, t = 0n) => ({ x, y, z, t });
/** The straight-line distance in space. Time is left out. */
export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** The id a {@link grid} gives the node at a column and row. */
export const cell = (x, y) => `${x},${y}`;
/**
 * A flat grid as a graph, with an edge each way between open neighbours. `open` leaves cells out,
 * which makes a map with walls.
 */
export const grid = (width, height, open = () => true) => {
    const nodes = new Map();
    for (let y = 0; y < height; y += 1)
        for (let x = 0; x < width; x += 1)
            if (open(x, y))
                nodes.set(cell(x, y), point(x, y));
    const edges = new Map();
    for (const [from, { x, y }] of nodes)
        for (const to of [cell(x + 1, y), cell(x, y + 1), cell(x - 1, y), cell(x, y - 1)])
            if (nodes.has(to))
                edges.set(`${from}>${to}`, { from, to, label: null });
    return { nodes, edges };
};
