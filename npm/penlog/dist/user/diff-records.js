/**
 * The records of a kind whose new versions hold only what changed. A version is written whole, or as a diff of the
 * one it replaces, whichever is worth it, and is read whole either way.
 *
 * A diff cannot be read without the version it was made of. So a chain of them is kept short, and when that version is redacted or moved the
 * log writes what the next one read as, so that it and those after it stay readable.
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { contentBytes } from '../kernel/content.js';
import { SUPERSEDES } from './answer.js';
import { changesIn, diffOf, isDiff, normalBody } from '../kernel/diff.js';
import { framesOf } from './frames.js';
import { versions } from './modes.js';
import { newestOf } from './newest.js';
const LONGEST = 32;
const DESCRIBED = { type: 'object', required: ['@diff'], additionalProperties: false };
/**
 * The same kind, whose records may also be diffs. Open the log with it (`kindsOf`) and give it to `diffRecords`. A program that
 * knows the kind without this refuses its diffs, and so `changedKinds` tells it as another schema: begin the next version of the name.
 *
 * The door can hold a diff to its form alone, since the version it was made of may come later. Whoever reads it holds the whole body to the
 * kind's schema.
 */
export function withDiffs(kind) {
    if (kind.archetype && kind.archetype._tag !== 'versioned')
        throw new PenError(`${kind.concept} has no versions, so nothing says what a diff is of`);
    if (kind.delete)
        throw new PenError(`${kind.concept} has records that end others`);
    // A mark that a model obeys could be put together from two halves that the door let in one by one.
    if (kind.agentic)
        throw new PenError(`${kind.concept} has its text cleaned at the door, whole`);
    const read = (body) => {
        if (!isDiff(body))
            return kind.read(body);
        changesIn(body);
        return body;
    };
    return {
        ...kind,
        read,
        diffs: kind,
        get described() {
            const { schema, ...rest } = kind.described;
            return { ...rest, schema: { anyOf: [schema, DESCRIBED] } };
        },
    };
}
/** The records of a kind that `withDiffs` gave, in a log that was opened with it. */
export function diffRecords(log, kind, options = {}) {
    const { concept, diffs: own } = kind;
    if (!own)
        throw new PenError(`${concept} takes no diffs: give the kind that withDiffs() makes`);
    const longest = options.longest ?? LONGEST;
    // As they were written, since here it matters which are diffs and which cannot be made whole.
    const { written } = log;
    const { wholes } = written;
    if (!wholes.takes(concept))
        throw new PenError(`open the log with kindsOf() of ${concept} as withDiffs() made it`);
    const newest = newestOf(written);
    const madeWhole = async (found) => {
        const all = await wholes.of(found);
        const out = { value: [], whole: [], without: [] };
        for (const r of found) {
            const made = all.get(r.id);
            if (!made || 'why' in made)
                out.without.push({ id: r.id, why: made?.why ?? '' });
            else {
                out.value.push({ ...r, body: made.body });
                out.whole.push(made);
            }
        }
        return out;
    };
    const append = async (d) => (await log.append([kind.draft(d)]))[0];
    const checked = (body) => {
        if (isDiff(body))
            throw new PenError('give the whole body: what changed is worked out here');
        return normalBody(own.read(body));
    };
    return {
        add: async (d) => append({ ...d, body: checked(d.body) }),
        replace: async (d) => {
            const body = checked(d.body);
            if (d.refs?.some((x) => x.role === SUPERSEDES))
                throw new PenError('replace() names the versions that this one takes the place of');
            // Highest stamp first, as `latest` shows them, and the diff is of the one it shows.
            const old = [...(await newest.of(concept, d.entity)).value].reverse();
            const refs = [...(d.refs ?? []), ...old.map((r) => ({ role: SUPERSEDES, target: r.id }))];
            const [first] = old;
            const base = first && (await wholes.of([first])).get(first.id);
            if (base && 'body' in base && base.chain.length <= longest) {
                const diff = diffOf(base.body, body);
                const size = (x) => contentBytes(d.entity, x).length;
                const [whole, small] = [size(body), diff ? size(diff) : Infinity];
                // A diff makes its record lean on others, so it has to save half. All of a chain together is no larger than
                // the body, so a read never opens more than twice what it gives.
                if (small * 2 <= whole && base.bytes + small <= whole)
                    return append({ ...d, body: diff, refs });
            }
            return append({ ...d, body, refs });
        },
        latest: async (entity) => {
            for (;;) {
                const [point, { era }] = [await log.point(), log];
                const { value: found, redacted, moved } = await newest.of(concept, entity);
                const { value: all, without } = await madeWhole([...found].reverse());
                if ((await log.point()) !== point || log.era !== era)
                    continue;
                const [value = null, ...others] = all;
                return { standing: 'as-held', value, others, redacted, moved, point, without };
            }
        },
        history: async (entity) => {
            const found = await versions(written, { concept, entity });
            const { value, without } = await madeWhole(found.value);
            return { ...found, value, without };
        },
        frames: async (entity, path, leaf) => {
            const found = await versions(written, { concept, entity });
            const { frames, without } = await framesOf(found.value, path, leaf, wholes);
            return { ...found, value: frames, without };
        },
    };
}
