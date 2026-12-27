import { type Group } from '@cosys/func';
import type { Graph, Id } from './graph.js';
/** A place and a moment. Time is a `bigint`, so nanoseconds since 1970 stay exact. */
export interface Point {
    /** Across. */
    readonly x: number;
    /** Down, in a grid. */
    readonly y: number;
    /** Height. */
    readonly z: number;
    /** Time. */
    readonly t: bigint;
}
/** Moves by a point, as a group: moves combine, staying put is empty, and each has a way back. */
export declare const translation: Group<Point>;
/** Makes a {@link Point}. Height and time are 0 unless given. */
export declare const point: (x: number, y: number, z?: number, t?: bigint) => Point;
/** The straight-line distance in space. Time is left out. */
export declare const distance: (a: Point, b: Point) => number;
/** The id a {@link grid} gives the node at a column and row. */
export declare const cell: (x: number, y: number) => Id;
/**
 * A flat grid as a graph, with an edge each way between open neighbours. `open` leaves cells out,
 * which makes a map with walls.
 */
export declare const grid: (width: number, height: number, open?: (x: number, y: number) => boolean) => Graph<Point, null>;
