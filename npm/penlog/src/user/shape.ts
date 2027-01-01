/** Where the cells of an array lie among its numbers, the last axis running fastest. @module */

/** From `low` up to but not including `high`, on each axis. */
export type Box = readonly (readonly [low: number, high: number])[];

export const cellsOf = (shape: readonly number[]): number => shape.reduce((n, s) => n * s, 1);

/** For each axis, how far apart two neighbours on it lie. */
export function stridesOf(shape: readonly number[]): number[] {
  const out = new Array<number>(shape.length);
  for (let i = shape.length - 1, n = 1; i >= 0; n *= shape[i--] as number) out[i] = n;
  return out;
}

/** The place of every cell of `shape`, in order, in an array where the axes lie `strides` apart. */
export function placesOf(shape: readonly number[], strides: readonly number[]): Int32Array {
  const out = new Int32Array(cellsOf(shape));
  let filled = 1;
  for (let i = shape.length - 1; i >= 0; i--) {
    // What is filled so far is repeated for each step along this axis.
    for (let k = 1; k < (shape[i] as number); k++)
      for (let j = 0; j < filled; j++)
        out[k * filled + j] = (out[j] as number) + k * (strides[i] as number);
    filled *= shape[i] as number;
  }
  return out;
}

/** The part of a box that an array of this size covers when it begins at `start`, or `null` when it covers none. */
export function shared(
  start: readonly number[],
  size: readonly number[],
  box: Box,
): (readonly [number, number])[] | null {
  const out = box.map(
    ([low, high], i) =>
      [
        Math.max(low, start[i] as number),
        Math.min(high, (start[i] as number) + (size[i] as number)),
      ] as const,
  );
  return out.every(([low, high]) => low < high) ? out : null;
}

/** Calls back for each run of neighbouring cells of that part: where it lies in the array, and where in the box. */
export function runsOf(
  start: readonly number[],
  size: readonly number[],
  box: Box,
  found: (source: number, target: number, length: number) => void,
): void {
  const part = shared(start, size, box);
  if (!part) return;
  const inArray = stridesOf(size);
  const inBox = stridesOf(box.map(([low, high]) => high - low));
  const spans = part.map(([low, high]) => high - low);
  const length = spans[spans.length - 1] as number;
  const outer = [...spans.slice(0, -1), 1];
  const sources = placesOf(outer, inArray);
  const targets = placesOf(outer, inBox);
  const first = (from: (i: number) => number, strides: readonly number[]): number =>
    part.reduce((n, [low], i) => n + (low - from(i)) * (strides[i] as number), 0);
  const source = first((i) => start[i] as number, inArray);
  const target = first((i) => (box[i] as Box[number])[0], inBox);
  for (let i = 0; i < sources.length; i++)
    found(source + (sources[i] as number), target + (targets[i] as number), length);
}
