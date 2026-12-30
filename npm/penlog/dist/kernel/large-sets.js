/**
 * Comparing sets too large to send, such as the records that two devices hold. `orderOf`
 * compares two sets that are both here. This asks another device about its set, in three steps, each
 * taken only when the one before did not settle it:
 *
 * 1. One hash over each set tells whether they are the same.
 * 2. When much differs, each side sends a Bloom filter of its set, about ten bits for an id. An id the
 *    filter does not know is certainly missing there. One it knows may still be missing, about once in a hundred.
 * 3. Ranges of ids are compared by their hashes, and only those that differ are split. This finds exactly
 *    what is left, so a filter's mistake never stands.
 *
 * Neither set may change while it is compared, which holds for a `LargeSet` and for a snapshot's ids.
 *
 * @module
 */
import { bytesToHex, sha256Bytes, sha256Hex } from '@cosys/crypto';
import { PenError } from '@cosys/meta';
/** A range with no more ids than this is not split, and its ids are asked for. */
const FEW = 32;
/** Ranges asked about at once. */
const ASKED = 256;
const HEX = [...'0123456789abcdef'];
const BEGINNINGS = HEX.flatMap((a) => HEX.map((b) => a + b));
const BITS = 10;
const HASHES = 7;
const encoder = new TextEncoder();
/** The places of an id in a filter, taken from its hash. */
function* placesOf(hash, bits) {
    const a = parseInt(hash.slice(32, 40), 16);
    const b = parseInt(hash.slice(40, 48), 16);
    // An odd step, so that the places of one id are not all the same one.
    const step = b % 2 === 0 ? b + 1 : b;
    for (let i = 0; i < HASHES; i++)
        yield (a + i * step) % bits;
}
function checkAsked(beginnings) {
    if (beginnings.length > ASKED || !beginnings.every((x) => /^[0-9a-f]{0,64}$/.test(x)))
        throw new PenError(`ask about at most ${ASKED} beginnings of hashes`);
}
/** Asks in parts, since a source answers only so much at once. */
async function askAll(beginnings, ask) {
    const out = [];
    for (let i = 0; i < beginnings.length; i += ASKED) {
        const some = beginnings.slice(i, i + ASKED);
        const answers = await ask(some);
        if (answers.length !== some.length)
            throw new PenError('not every range was answered');
        out.push(...answers);
    }
    return out;
}
/** A set of ids made ready to be compared. Another device may ask it questions. */
export class LargeSet {
    items;
    constructor(items) {
        this.items = items;
    }
    static of(ids) {
        const items = [...new Set(ids)].map((id) => [
            bytesToHex(sha256Bytes(encoder.encode(id))),
            id,
        ]);
        return new LargeSet(items.sort(([a], [b]) => (a < b ? -1 : 1)));
    }
    get size() {
        return this.items.length;
    }
    has(id) {
        const hash = bytesToHex(sha256Bytes(encoder.encode(id)));
        return this.items[this.from(hash)]?.[1] === id;
    }
    async head() {
        const { count, digest } = this.range('');
        return { size: count, digest };
    }
    /** @internal */
    filter() {
        const out = new Uint8Array(Math.ceil((this.size * BITS) / 8) + 1);
        for (const [hash] of this.items)
            for (const at of placesOf(hash, out.length * 8))
                out[at >> 3] = out[at >> 3] | (1 << (at & 7));
        return out;
    }
    /** The ids that a filter certainly does not know. @internal */
    notIn(filter) {
        if (filter.length === 0)
            throw new PenError('a filter has at least one byte');
        const knows = (hash) => {
            for (const at of placesOf(hash, filter.length * 8))
                if (!(filter[at >> 3] & (1 << (at & 7))))
                    return false;
            return true;
        };
        return this.items.filter(([hash]) => !knows(hash)).map(([, id]) => id);
    }
    async unknownTo(filter) {
        return { ids: this.notIn(filter), filter: this.filter() };
    }
    async ranges(beginnings) {
        checkAsked(beginnings);
        return beginnings.map((x) => this.range(x));
    }
    async idsUnder(beginnings) {
        checkAsked(beginnings);
        if (beginnings.some((x) => this.within(x).length > FEW))
            throw new PenError(`ask for ids only where there are at most ${FEW}`);
        return beginnings.map((x) => this.idsIn(x));
    }
    /** This set with some ids added and others left out. @internal */
    changed(add, leave) {
        return LargeSet.of([...this.items.map(([, id]) => id).filter((id) => !leave.has(id)), ...add]);
    }
    /** @internal */
    idsIn(beginning) {
        return this.within(beginning).map(([, id]) => id);
    }
    /** @internal */
    range(beginning) {
        const items = this.within(beginning);
        return {
            count: items.length,
            digest: sha256Hex(encoder.encode(items.map(([h]) => h).join(''))),
        };
    }
    within(beginning) {
        // Above every hex digit.
        return this.items.slice(this.from(beginning), this.from(`${beginning}g`));
    }
    /** The first item whose hash is not below this. */
    from(hash) {
        let low = 0;
        let high = this.items.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (this.items[middle][0] < hash)
                low = middle + 1;
            else
                high = middle;
        }
        return low;
    }
}
/** Looks for what differs, until all of it is found or `enough` is. */
async function search(mine, source, enough) {
    const onlyMine = new Set();
    const onlyTheirs = new Set();
    const found = { mine: onlyMine, theirs: onlyTheirs };
    const head = await source.head();
    if (head.digest === mine.range('').digest)
        return found;
    /** What the other side is thought to hold: this set, put right by what was found. */
    let thought = mine;
    const differing = async (beginnings) => {
        const ranges = await askAll(beginnings, (some) => source.ranges(some));
        // Without this, a source that makes up its answers could keep this going for ever.
        if (ranges.reduce((n, { count }) => n + count, 0) > head.size)
            throw new PenError('the ranges hold more than the set does');
        return beginnings
            .map((beginning, at) => ({ beginning, ...ranges[at] }))
            .filter(({ beginning, digest }) => digest !== thought.range(beginning).digest);
    };
    const large = Math.max(head.size, mine.size) > FEW * HEX.length;
    const start = large ? BEGINNINGS : [''];
    let open = await differing(start);
    if (large && open.length > start.length / 2) {
        const answer = await source.unknownTo(mine.filter());
        for (const id of answer.ids)
            if (!mine.has(id))
                onlyTheirs.add(id);
        for (const id of mine.notIn(answer.filter))
            onlyMine.add(id);
        if (enough(onlyMine, onlyTheirs))
            return found;
        thought = mine.changed(onlyTheirs, onlyMine);
        open = await differing(start);
    }
    while (open.length > 0) {
        if (open.some(({ beginning, count }) => count > FEW && beginning.length === 64))
            throw new PenError('one hash was said to stand for many ids');
        const few = open.filter(({ count }) => count <= FEW).map(({ beginning }) => beginning);
        const next = open
            .filter(({ count }) => count > FEW)
            .flatMap(({ beginning }) => HEX.map((x) => beginning + x));
        for (const [at, ids] of (await askAll(few, (some) => source.idsUnder(some))).entries()) {
            const there = new Set(ids);
            for (const id of there) {
                onlyMine.delete(id);
                if (!mine.has(id))
                    onlyTheirs.add(id);
            }
            for (const id of thought.idsIn(few[at])) {
                if (there.has(id))
                    continue;
                onlyTheirs.delete(id);
                if (mine.has(id))
                    onlyMine.add(id);
            }
        }
        if (enough(onlyMine, onlyTheirs))
            break;
        open = next.length > 0 ? await differing(next) : [];
    }
    return found;
}
/**
 * Exactly what each of two large sets has that the other lacks. It costs about what differs, and not what
 * the sets hold, once they are large. For two sets that are both here and small, compare them directly.
 */
export async function differenceOfLargeSets(mine, theirs) {
    const found = await search(mine, theirs, () => false);
    return { mine: [...found.mine].sort(), theirs: [...found.theirs].sort() };
}
/** How this large set stands to another device's, as `orderOf` says it. It stops once they are known to be apart. */
export async function orderOfLargeSets(mine, theirs) {
    const found = await search(mine, theirs, (a, b) => a.size > 0 && b.size > 0);
    if (found.mine.size > 0)
        return found.theirs.size > 0 ? 'apart' : 'contains';
    return found.theirs.size > 0 ? 'within' : 'same';
}
