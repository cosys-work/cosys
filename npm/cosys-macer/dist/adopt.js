import { encode } from './codec.js';
import { RefCodec } from './generated.js';
/** Whether `a` counts for `party`'s devices: the party signed it, or a seal covers it. */
export function counts(party, a, same) {
    return same(a.author, party) || a.sealed;
}
/** The adoption of `product` that `party`'s devices follow: the latest that counts, if any. */
export function latestAdoption(party, product, rows, same) {
    let latest;
    for (const a of rows) {
        if (!counts(party, a, same) || a.adopt.product !== product)
            continue;
        if (latest === undefined || latest.pos < a.pos)
            latest = a;
    }
    return latest;
}
/** Two refs are one when their deterministic CBOR is (ADR-37 §9a). */
function sameRef(a, b) {
    const x = encode(RefCodec, a);
    const y = encode(RefCodec, b);
    return x.length === y.length && x.every((v, i) => v === y[i]);
}
/**
 * **Whether `party`'s device installs `release`** (`mayInstall`; PLAN M62-2): the latest adoption of
 * its product that counts names it, and it is signed and listed. A release no adoption names, one a
 * later adoption replaced, an unsigned one and one whose listing has ended are all refused. Two
 * devices holding the same rows decide alike (`mayInstall_perm`), and at most one release of a
 * product installs (`mayInstall_unique`).
 */
export function mayInstall(party, rows, release, same) {
    const a = latestAdoption(party, release.product, rows, same);
    return (a !== undefined && sameRef(a.adopt.release, release.release) && release.signed && release.listed);
}
