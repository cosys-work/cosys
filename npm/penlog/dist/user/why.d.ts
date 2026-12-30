/**
 * Whom an answer rests on. The records behind a row are its provenance, and a reader accepts the row
 * when it follows from records they trust. For a question that only grows both come from
 * asking it again of fewer records, so no engine has to carry a mark along with each row.
 *
 * @module
 */
import type { Readable } from '../kernel/log.js';
import type { SqlRow } from './sql.js';
import type { Way } from './plan.js';
/**
 * The log as someone sees who takes only what these authors wrote. Every read takes it in place of the
 * log, and trusting one more author only adds records. A version by anyone else replaces nothing here.
 *
 * It is as good as the authors are: a `SealedLog` checks signatures, and in a `Log` that is its door's work.
 */
export declare function writtenBy(log: Readable, authors: Iterable<string>): Readable;
/** Whether one of `rows` is `row`, or what it became as its bounds moved. */
export declare const reached: (row: SqlRow, rows: readonly SqlRow[], ways: Readonly<Record<string, Way>>) => boolean;
/**
 * A least set that is still enough: none of it can be left out. `enough` must hold of every larger set
 * once it holds of one. Takes about `k log n` calls to find `k` of `n` (Junker's QuickXplain). `null` when
 * all of them are not enough, or more than `most` are needed.
 */
export declare function leastOf<T>(all: readonly T[], enough: (some: readonly T[]) => Promise<boolean>, most: number): Promise<T[] | null>;
