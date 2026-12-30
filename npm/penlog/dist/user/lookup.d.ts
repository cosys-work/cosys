/**
 * Which rows of a tile hold a value at a path: a list for each value, so that a search looks only at rows
 * that can match. A list belongs to one tile, is made when a path is first asked for, and goes with the
 * tile when a record in it is redacted. It only proposes rows, and the caller still tests each one.
 *
 * @module
 */
import type { Clue } from '../kernel/filter.js';
import type { Part } from '../kernel/log.js';
/**
 * The rows of a part, as `log.parts` gives it, that can match: those of the shortest list among the
 * clues and the entities. Every row when there is nothing to go by.
 */
export declare function proposed({ tile, rows }: Part, clues: readonly Clue[], entities: ReadonlySet<string> | null): readonly number[];
