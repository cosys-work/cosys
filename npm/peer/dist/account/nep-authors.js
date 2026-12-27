import { bytesToHex, ed25519, hexToBytes } from '../deps.js';
/**
 * **Which nep authors write an account's rows on topics** (ADR-37 §12 T1 as corrected 2026-12-18;
 * PLAN M61-10). Her own health rows carry no signature of their own: on the session, the sealed
 * session or mailbox says they are hers. On a topic the author of each operation is a device's nep
 * key (`nepPhoneSeed`), which nobody can tie to her from her public key alone, and a grantee who
 * knows the topic could write rows that look like hers under another author. So her account key
 * signs a row that joins each device's nep author, and a receiver lands a row only from an author
 * this list joins.
 *
 * **A retire names a cutoff per log**: the last sequence number accepted from that author on each
 * of its logs, a log it does not name having none. A row at or below its log's cutoff lands, in
 * any order; one above is refused. Several retires of one author fold by the minimum per log, and
 * a join after a retire does not undo it, so the list is a function of the set of rows and every
 * receiver holding the same rows decides the same (ADR-27 §10.3). A lost phone is retired at its
 * last known-good sequence. A row from an author no join names yet waits, since its join may still
 * arrive.
 *
 * Its own context, so a row of this list can never pass for an install row or a clinic's computer.
 */
const CONTEXT = 'cosys-account/nep-authors/v1\n';
const HEX_64 = /^[0-9a-f]{64}$/;
const HEX_128 = /^[0-9a-f]{128}$/;
const isSeq = (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
/** The cutoffs in log order, each log once, or null when they are not well formed. */
function sortedCutoffs(cutoffs) {
    if (!Array.isArray(cutoffs))
        return null;
    const out = [];
    for (const cutoff of cutoffs) {
        if (typeof cutoff !== 'object' || cutoff === null)
            return null;
        const { log, seq } = cutoff;
        if (!isSeq(log) || !isSeq(seq))
            return null;
        out.push({ log, seq });
    }
    out.sort((a, b) => a.log - b.log);
    if (out.some((cutoff, index) => index > 0 && out[index - 1].log === cutoff.log))
        return null;
    return out;
}
/** What the signature covers, in one fixed order, so the bytes are the same on every receiver. */
function message(fields, accountKey, cutoffs) {
    const body = JSON.stringify([
        accountKey,
        fields.id,
        fields.kind,
        fields.deviceId,
        fields.author,
        fields.at,
        cutoffs.map((cutoff) => [cutoff.log, cutoff.seq]),
    ]);
    return new TextEncoder().encode(CONTEXT + body);
}
/** A join or a retire, signed with the account's seed. */
export function signNepAuthorRow(accountSeed, fields) {
    if (!HEX_64.test(fields.author))
        throw new TypeError('a nep author row names an author in lowercase hex');
    const cutoffs = sortedCutoffs(fields.cutoffs);
    if (cutoffs === null)
        throw new TypeError('a cutoff is a log and a sequence number, each log once');
    if (fields.kind === 'join' && cutoffs.length > 0)
        throw new TypeError('a join names no cutoff');
    const accountKey = bytesToHex(ed25519.getPublicKey(accountSeed));
    const row = { ...fields, cutoffs };
    return {
        ...row,
        accountKey,
        signature: bytesToHex(ed25519.sign(message(row, accountKey, cutoffs), accountSeed)),
    };
}
/** Whether a row is this account's, signed with its key, and well formed. Never throws. */
export function verifyNepAuthorRow(row, accountKey) {
    if (typeof row !== 'object' || row === null)
        return false;
    if (row.accountKey !== accountKey || !HEX_64.test(accountKey))
        return false;
    if (typeof row.signature !== 'string' || !HEX_128.test(row.signature))
        return false;
    if (typeof row.author !== 'string' || !HEX_64.test(row.author))
        return false;
    if (row.kind !== 'join' && row.kind !== 'retire')
        return false;
    if (typeof row.id !== 'string' ||
        row.id === '' ||
        typeof row.deviceId !== 'string' ||
        row.deviceId === '')
        return false;
    if (typeof row.at !== 'string')
        return false;
    const cutoffs = sortedCutoffs(row.cutoffs);
    if (cutoffs === null || (row.kind === 'join' && cutoffs.length > 0))
        return false;
    try {
        return ed25519.verify(hexToBytes(row.signature), message(row, accountKey, cutoffs), hexToBytes(accountKey));
    }
    catch {
        return false;
    }
}
/** The account's nep authors: the fold of its verified rows, the same in any order. */
export function foldNepAuthors(rows, accountKey) {
    const out = new Map();
    // Each row once, by id, so a row delivered twice counts once.
    const seen = new Set();
    for (const row of rows) {
        if (seen.has(row.id) || !verifyNepAuthorRow(row, accountKey))
            continue;
        seen.add(row.id);
        const held = out.get(row.author) ?? { deviceId: row.deviceId, joined: false, retires: null };
        if (row.kind === 'join')
            held.joined = true;
        else
            held.retires = [...(held.retires ?? []), [...row.cutoffs]];
        out.set(row.author, held);
    }
    return new Map([...out].map(([author, held]) => [
        author,
        { author, deviceId: held.deviceId, joined: held.joined, retires: held.retires },
    ]));
}
/**
 * The cutoff for one log of a retired author: the minimum over its retires, a retire that does not
 * name the log counting as none accepted (-1). Null while the author is not retired.
 */
export function nepCutoff(author, log) {
    if (author.retires === null)
        return null;
    let cutoff = Number.POSITIVE_INFINITY;
    for (const retire of author.retires) {
        cutoff = Math.min(cutoff, retire.find((one) => one.log === log)?.seq ?? -1);
    }
    return cutoff;
}
/**
 * What a receiver does with a row from a topic: `land` it, let it `wait` for a join that may still
 * arrive, or `refuse` it as above its log's cutoff. A function of the list alone, so of the set of
 * rows, never of the order they came in.
 */
export function nepRowStanding(authors, row) {
    const author = authors.get(row.author);
    if (author === undefined)
        return 'wait';
    const cutoff = nepCutoff(author, row.log);
    if (cutoff !== null && row.seq > cutoff)
        return 'refuse';
    return author.joined ? 'land' : 'wait';
}
