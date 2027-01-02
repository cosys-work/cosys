/**
 * Versions that hold only what changed (`diff.ts`), made whole again. A log does this where it opens a tile, so whoever
 * reads the log finds whole versions and need not know of diffs.
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { Cache } from './cache.js';
import { contentBytes } from './content.js';
import { alike, isDiff, withDiff } from './diff.js';
import { SUPERSEDES } from './log.js';
/**
 * The concept of a version written whole by itself, when what it was made of is about to go. It is no version: it
 * says what one read as, which then stays readable, and so do those after it. A log writes it when it redacts or moves.
 */
export const WHOLE_VERSION = 'whole-version@1';
/** The role that points from it to that version. */
export const WHOLE_OF = 'whole-of';
/** The version that a diff is of: the first that it takes the place of. */
export const baseOf = (r) => r.refs.find((x) => x.role === SUPERSEDES)?.target;
/** Bytes of whole bodies kept in memory, so that an update does not read its chain again. */
const KEPT = 16 << 20;
const why = (e) => {
    if (e instanceof PenError)
        return e.message;
    throw e;
};
/** Nobody can write on a body that others share. What is frozen already was shared, and is not gone through again. */
function frozen(x) {
    if (typeof x !== 'object' || x === null || Object.isFrozen(x))
        return x;
    for (const y of Object.values(x))
        frozen(y);
    return Object.freeze(x);
}
/** Makes versions whole, in one log. */
export class Wholes {
    written;
    read;
    copied;
    kept = new Cache(KEPT);
    /** Those that were held to the schema of their kind, with what it read of them. */
    checked = new WeakMap();
    constructor(
    /** The records with these ids as they were written, for those that are held. */
    written, 
    /** What a whole body of each concept that takes diffs has to be. */
    read, 
    /** What is held whole of these versions, for those whose base is gone. */
    copied) {
        this.written = written;
        this.read = read;
        this.copied = copied;
    }
    /** Whether the versions of a concept may be diffs. */
    takes(concept) {
        return this.read.has(concept);
    }
    get concepts() {
        return [...this.read.keys()];
    }
    /** A key came or went, so what was made before may be wrong now. */
    forget() {
        this.kept.drop(() => true);
    }
    /** Each of these whole, or why it is not. What they were made from is read as well. */
    async of(records) {
        const held = new Map(records.map((r) => [r.id, r]));
        const done = new Map();
        const copied = new Map();
        for (let want = records; want.length > 0;) {
            const missing = new Set();
            const small = want.filter((r) => isDiff(r.body));
            for (const [id, copy] of await this.copied(small))
                copied.set(id, copy);
            for (const r of want) {
                const base = isDiff(r.body) && !copied.has(r.id) ? baseOf(r) : undefined;
                // Taken out of what is kept now, since it may be let go while others are read.
                for (const id of base === undefined ? [r.id] : [r.id, base]) {
                    const had = this.kept.get(id);
                    if (had)
                        done.set(id, had);
                }
                if (base !== undefined && !held.has(base) && !done.has(r.id) && !done.has(base))
                    missing.add(base);
            }
            const next = [];
            if (missing.size > 0)
                for (const [id, r] of await this.written([...missing])) {
                    held.set(id, r);
                    if ('id' in r)
                        next.push(r);
                }
            want = next;
        }
        for (const r of records)
            this.make(r, held, done, copied);
        return new Map(records.map((r) => [r.id, this.asRead(r, done.get(r.id))]));
    }
    asRead(r, made) {
        if ('why' in made)
            return made;
        let out = this.checked.get(made);
        if (out === undefined) {
            try {
                const body = this.read.get(r.concept)?.(made.body);
                out = alike(body, made.body) ? made : { ...made, body: frozen(body) };
            }
            catch (e) {
                out = { why: why(e), as: 'invalid', by: null, base: r.id, chain: made.chain };
            }
            this.checked.set(made, out);
        }
        return out;
    }
    /** Goes down to what is whole and then up again, without calling itself: a chain from elsewhere may be of any length. */
    make(last, held, done, copied) {
        const up = [];
        const seen = new Set();
        let below;
        const not = (base, said, as = 'invalid', by = null) => ({
            ...{ why: said, as, by, base },
            chain: [base],
        });
        for (let r = last; r;) {
            below = done.get(r.id);
            if (below !== undefined)
                break;
            if (seen.has(r.id)) {
                below = not(r.id, 'it is made from itself');
                break;
            }
            seen.add(r.id);
            up.push(r);
            if (!isDiff(r.body) || copied.has(r.id))
                break;
            const base = baseOf(r);
            if (base === undefined) {
                below = not(r.id, 'it names no version it was made of');
                break;
            }
            below = done.get(base);
            if (below !== undefined)
                break;
            const next = held.get(base);
            if (!next)
                below = not(base, `${base} cannot be read`, 'sealed');
            else if (!('id' in next))
                below = not(base, `${base} cannot be read`, next.as, next.by);
            else if (next.concept !== r.concept || next.entity !== r.entity)
                below = not(r.id, `${base} is not a version of the same thing`);
            else {
                r = next;
                continue;
            }
            break;
        }
        for (const r of up.reverse()) {
            below = this.step(r, below, copied.get(r.id));
            done.set(r.id, below);
            if ('body' in below)
                this.kept.set(r.id, below, contentBytes(r.entity, below.body).length);
        }
    }
    step(r, below, copy) {
        // The id of the copy is in the chain, so that what was made of it goes when it does.
        if (copy)
            return { body: frozen(copy.body), chain: [copy.id, r.id], bytes: 0 };
        if (!isDiff(r.body))
            return { body: frozen(r.body), chain: [r.id], bytes: 0 };
        const chain = [...below.chain, r.id];
        if (!below || 'why' in below)
            return { ...below, chain };
        try {
            const body = withDiff(below.body, r.body);
            const bytes = below.bytes + contentBytes(r.entity, r.body).length;
            return { body: frozen(body), chain, bytes };
        }
        catch (e) {
            return { why: why(e), as: 'invalid', by: null, base: r.id, chain };
        }
    }
}
