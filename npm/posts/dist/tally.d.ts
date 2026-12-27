/**
 * Counting a post's votes into an up and a down total, with no way to compare two posts.
 *
 * @module
 */
import type { SyncEntry } from '@cosys/record/row';
/**
 * A post's votes, counted (founder, 2026-10-22, ADR-24 §7 amending §6): **totals are shown, and
 * nothing is ordered by them.** A feed is in time order whatever its votes say, so this returns
 * two numbers for one post and has no way to compare two posts. Each voter counts once, by their
 * latest vote; a vote another row superseded or retracted is the caller's `current_entries` to
 * leave out, as for every row.
 */
export interface Tally {
    /** How many voters' latest vote is up. */
    readonly up: number;
    /** How many voters' latest vote is down. */
    readonly down: number;
    /** This reader's own vote, when they have cast one. */
    readonly mine: 'up' | 'down' | null;
}
/**
 * The votes on `post` among `votes`, as `me` reads them. Rows that are not votes on `post` are
 * skipped, and each voter counts once, by their vote with the latest id.
 */
export declare function tallyOf(post: string, votes: readonly SyncEntry[], me: string): Tally;
