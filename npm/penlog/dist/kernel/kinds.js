/**
 * One definition for each kind of record: the reader that the door uses, the types of what is written and read, and the
 * columns to pack. What a kind takes stays as it is under its name, so a build can hold it to what was saved of it.
 *
 * @module
 */
import { PenError } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
const VERSIONED = /^[^\s@]+@[1-9]\d*$/;
/**
 * Defines a kind. Give samples of what it takes and of what it refuses. A rule that a schema cannot describe, such as
 * Zod's `refine`, is held to them alone.
 */
export function kind(concept, o) {
    if (!VERSIONED.test(concept))
        throw new PenError(`${concept} has no version, as reading@1 has, so it could never change`);
    const { validate, vendor, jsonSchema } = o.body['~standard'];
    const read = (body) => {
        const found = validate(body);
        if (found instanceof Promise)
            throw new PenError(`the schema of ${concept} waits for something, and the door cannot`);
        if (found.issues)
            throw new PenError(found.issues.map(told).join('; '));
        return found.value;
    };
    const described = () => {
        const { $schema: _, ...schema } = jsonSchema?.input({ target: 'draft-2020-12' }) ?? { vendor };
        return { schema, samples: o.samples.map((given) => sampled(read, given)) };
    };
    return {
        concept,
        read,
        draft: ({ entity, body, stamp = Date.now(), refs = [] }) => ({
            concept,
            entity,
            body,
            stamp,
            refs,
        }),
        ...(o.shape && { shape: o.shape }),
        get described() {
            return described();
        },
    };
}
function told(issue) {
    const path = (issue.path ?? []).map((p) => String(typeof p === 'object' ? p.key : p));
    return path.length > 0 ? `${path.join('.')}: ${issue.message}` : issue.message;
}
function sampled(read, given) {
    try {
        // As a file would give it back.
        return { given, reads: JSON.parse(JSON.stringify(read(given) ?? null)) };
    }
    catch (e) {
        if (e instanceof PenError)
            return { given, reads: null, refused: true };
        throw e;
    }
}
/** For a sealed `PenLog.open`: a door that knows these kinds and no others, and the columns of each. */
export function kindsOf(kinds) {
    const byName = named(kinds);
    return {
        content: (concept, { entity, body }) => {
            const known = byName.get(concept);
            return known ? { entity, body: known.read(body) } : null;
        },
        shapes: Object.fromEntries(kinds.flatMap((k) => (k.shape ? [[k.concept, k.shape]] : []))),
    };
}
/**
 * For a sealed `PenLog.open`: a door that reads each concept with its codec, such as `CONCEPTS` of `@cosys/macer`, whose
 * types and checks are written from the Lean spec. A record that ends another has no body, and is let through.
 */
export const contentOfCodecs = (codecs) => (concept, { entity, body }) => {
    const codec = Object.hasOwn(codecs, concept) ? codecs[concept] : undefined;
    if (!codec)
        return null;
    if (body === null)
        return { entity, body };
    const read = codec.fromJson(body);
    if (!codec.valid(read))
        throw new PenError(`it is not a valid ${concept}`);
    return { entity, body: codec.toJson(read) };
};
function named(kinds) {
    const out = new Map(kinds.map((k) => [k.concept, k]));
    if (out.size < kinds.length)
        throw new PenError('two kinds have the same name and version');
    return out;
}
/** What to save of these kinds, in a file beside them. Add to it, and change nothing in it. */
export const describedKinds = (kinds) => Object.fromEntries([...named(kinds)].map(([name, k]) => [name, k.described]));
/**
 * What differs from what was saved, in words, for a test that expects none. Records are never rewritten, so a kind that
 * is saved must go on reading as it did, and stay.
 */
export function changedKinds(kinds, saved) {
    const now = named(kinds);
    const next = (name) => name.replace(/\d+$/, (n) => String(Number(n) + 1));
    const out = [];
    for (const [name, was] of Object.entries(saved)) {
        const k = now.get(name);
        if (!k) {
            out.push(`${name} is gone, and records of it can still arrive: keep it`);
            continue;
        }
        // By the old samples, whatever samples it has now.
        for (const s of was.samples) {
            const reads = sampled(k.read, s.given);
            if (canonicalJson(reads) !== canonicalJson(s))
                out.push(`${name} reads ${canonicalJson(s.given)} as ${wording(reads)}, and it was ${wording(s)}: leave it, and begin ${next(name)}`);
        }
        if (canonicalJson(k.described.schema) !== canonicalJson(was.schema))
            out.push(`${name} has another schema than was saved: leave it, and begin ${next(name)}`);
    }
    for (const name of now.keys())
        if (!Object.hasOwn(saved, name))
            out.push(`${name} is new: save what describedKinds says of it`);
    return out;
}
const wording = (s) => (s.refused ? 'refused' : canonicalJson(s.reads));
