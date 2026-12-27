/**
 * Catching up on one append-only log (ADR-35 §2; PLAN M51-6; moved here with M51-18): what two
 * computers say of a log they both keep, and from where one sends the other what it lacks.
 *
 * A log's ids only grow, but a log can reach a computer in pieces (some rows by the mailbox, some in
 * the room), so "the highest id held" alone would leave a hole in the middle for good. The digest of
 * every id held says whether the other computer holds the same prefix: if it does, the rest goes
 * from its cursor; if not, the whole log goes and it keeps what it lacks.
 */
/** One log as a computer holds it: its latest id and the digest of every id it holds. */
export interface LogHeld {
    readonly lastId: string | null;
    readonly digest: string;
}
/** The digest of a log's ids, in id order. */
export declare function logDigest(ids: readonly string[]): string;
/** What this computer says of a log it holds. */
export declare function logHeld(ids: readonly string[]): LogHeld;
/**
 * From where to send the other computer this log: `null` for the whole log, an id to send what is
 * after it, or `'nothing'` when it holds all of it.
 */
export declare function sendFrom(mine: readonly string[], theirs: LogHeld | undefined): string | null | 'nothing';
