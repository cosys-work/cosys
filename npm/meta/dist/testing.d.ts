/**
 * Small-set generators for records and logs, shared by this package's tests and by anyone writing
 * laws over their own concepts: three authors, two entities, four stamps, so ties and repeats are
 * common.
 *
 * @module
 */
import type { Rec } from './macer.js';
import { PenLog } from './log.js';
import { type Gen } from './laws.js';
export declare const AUTHORS: readonly ["ana", "bina", "chandra"];
export declare const ENTITIES: readonly ["e1", "e2"];
export declare const STAMPS: readonly [1, 2, 3, 4];
/** A record of `concept` with a body from `body`, its id made from its fields so equal fields give one id. */
export declare const recordGen: <B>(concept: string, body: Gen<B>) => Gen<Rec<B>>;
/** A log of up to `max` records drawn from `g` (records with one id are one record). */
export declare const logGen: <B>(g: Gen<Rec<B>>, max?: number) => Gen<PenLog<B>>;
