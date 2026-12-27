import { bytesToHex, sha256 } from '../deps.js';
/** The digest of a log's ids, in id order. */
export function logDigest(ids) {
    return bytesToHex(sha256(new TextEncoder().encode([...ids].sort().join('\n'))));
}
/** What this computer says of a log it holds. */
export function logHeld(ids) {
    const sorted = [...ids].sort();
    return { lastId: sorted[sorted.length - 1] ?? null, digest: logDigest(sorted) };
}
/**
 * From where to send the other computer this log: `null` for the whole log, an id to send what is
 * after it, or `'nothing'` when it holds all of it.
 */
export function sendFrom(mine, theirs) {
    if (theirs === undefined || theirs.lastId === null)
        return mine.length === 0 ? 'nothing' : null;
    const last = theirs.lastId;
    if (logDigest(mine.filter((id) => id <= last)) !== theirs.digest)
        return null;
    const myLast = [...mine].sort()[mine.length - 1];
    return myLast === undefined || last >= myLast ? 'nothing' : last;
}
