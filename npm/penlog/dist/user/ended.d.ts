/**
 * What a deletion takes out of the latest versions.
 *
 * @module
 */
import { type Part } from '../kernel/log.js';
/**
 * The records among these that are no version in force: those that end another, and those that are ended. An ending
 * counts once the request that it answers is among these too and asks for that record, in whatever order they came.
 * One that names no request, as when a grant is withdrawn, counts at once. PrismQL and the tables of versions say the same.
 */
export declare function endedIn(all: readonly Part[]): ReadonlySet<string>;
