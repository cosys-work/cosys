/**
 * Writing a post, a reaction or a reshare (ADR-24 §1). Each is a row in its author's own log, so
 * it merges by ULID, travels either transport, and is retracted with the substrate's tombstone
 * like any other. The gate runs before the row exists: a post that cites a record is never
 * written, rather than written and then withheld.
 *
 * @module
 */
import { ulid } from '@cosys/crypto/ulid';
import { entryRef, keyRef, normaliseRefs } from '@cosys/record/refs';
import { blankRowFields } from '@cosys/record/row-fields';
import { postGateProblems } from './gate.js';
import { audienceOf, authorOf, mayRevise, PAYLOAD_MAX, parsePostPayload, POST_PAYLOAD_SCHEMAS, viewSettingOf, } from './schema.js';
/**
 * Thrown when a row of this modality cannot be written: it fails its kind's schema, would not fit
 * in one row, or does not pass the gate. No row is returned.
 */
export class PostRefused extends Error {
    problems;
    /** A refusal carrying every reason found: schema messages, or the gate's `PostRefusal` codes. */
    constructor(problems) {
        super(`this row cannot be written: ${problems.join(', ')}`);
        this.problems = problems;
    }
}
function write(kind, author, refs, body, lookup, now, supersedesId = null, attachments = []) {
    const parsed = POST_PAYLOAD_SCHEMAS[kind].safeParse({ refs: normaliseRefs(refs), ...body });
    if (!parsed.success)
        throw new PostRefused(parsed.error.issues.map((issue) => issue.message));
    const payload = JSON.stringify(parsed.data);
    if (payload.length > PAYLOAD_MAX)
        throw new PostRefused([TOO_LONG]);
    // The files' digests, so the gate sees at writing what it sees again at sending (PLAN M25-10).
    const problems = postGateProblems({ kind, payload }, attachments, lookup);
    if (problems.length > 0)
        throw new PostRefused(problems);
    const at = new Date(now).toISOString();
    return {
        id: ulid(now),
        kind,
        occurredAt: at,
        recordedAt: at,
        deviceId: author.deviceId,
        source: 'manual',
        supersedesId,
        targetId: null,
        payload,
        ...blankRowFields(),
    };
}
const addressedBy = (author, audience) => [
    keyRef('author', author.key),
    ...audience.map((unit) => keyRef('audience', unit)),
];
/**
 * A new post by `author` to `input.audience`, as a row in the author's log written from
 * `author.deviceId`. It may answer one row of this modality (`replyTo`), name people
 * (`mentions`) and name collaborators who may write new versions of it. The editing state is
 * left off, not refused, when the row would not carry it. Throws `PostRefused` when the row fails its schema, would not
 * fit in one row, or cites a row the gate refuses.
 */
export function createPost(author, input, lookup, now = Date.now()) {
    const refs = [
        ...addressedBy(author, input.audience),
        ...(input.beyond === undefined ? [] : [keyRef('beyond', input.beyond)]),
        ...(input.replyTo === undefined ? [] : [entryRef('reply_to', input.replyTo)]),
        ...(input.mentions ?? []).map((unit) => keyRef('mention', unit)),
        ...(input.collaborators ?? []).map((unit) => keyRef('collaborator', unit)),
    ];
    const views = input.views ?? 'none';
    return writeWithDoc(author, refs, {
        text: input.text,
        ...(views === 'none' ? {} : { views }),
        ...(input.replies === 'off' ? { v: 2, replies: 'off' } : {}),
    }, input.doc, lookup, now, null, input.attachments ?? []);
}
const TOO_LONG = 'longer than one row carries; write it as several';
/**
 * A post with its editing state when the row carries both, and without it when it does not: the
 * words are the post and the state is how it merges, so a long post keeps its words and the next
 * editor starts from them (`postDocSchema`).
 */
function writeWithDoc(author, refs, body, doc, lookup, now, supersedesId = null, attachments = []) {
    if (doc === undefined)
        return write('public:post', author, refs, body, lookup, now, supersedesId, attachments);
    try {
        return write('public:post', author, refs, { ...body, doc }, lookup, now, supersedesId, attachments);
    }
    catch (error) {
        if (!(error instanceof PostRefused) || !error.problems.includes(TOO_LONG))
            throw error;
        return write('public:post', author, refs, body, lookup, now, supersedesId, attachments);
    }
}
/**
 * A new version of a post, by its author or a collaborator it names (ADR-24 §7). The row
 * supersedes the one it revises and keeps its author, audience, collaborators and view setting;
 * only the words and the editing state change. It is written under the reviser's own device, so
 * each version says who wrote it, and the original stays in the log as every superseded row does.
 * The earlier version's state is never carried over: it describes the earlier words.
 */
export function revisePost(writer, post, change, lookup, now = Date.now()) {
    const original = parsePostPayload('public:post', post.payload);
    if (original === null)
        throw new PostRefused(['not a post']);
    const { doc: _earlier, ...kept } = original;
    const revision = { ...kept, text: change.text };
    if (!mayRevise(original, revision, writer.key)) {
        throw new PostRefused(['only its author or a collaborator it names writes a new version']);
    }
    const { refs, ...body } = revision;
    return writeWithDoc(writer, refs, body, change.doc, lookup, now, post.id, change.attachments ?? []);
}
/** A vote, addressed to the post's audience so its totals are theirs to see (ADR-24 §7). */
export function createVote(author, input, lookup, now = Date.now()) {
    const post = parsePostPayload('public:post', input.post.payload);
    if (post === null)
        throw new PostRefused(['not a post']);
    const refs = [...addressedBy(author, audienceOf(post)), entryRef('subject', input.post.id)];
    return write('public:vote', author, refs, { vote: input.vote }, lookup, now);
}
/**
 * That `author` opened a post, when the post asks to be told (ADR-24 §7): addressed to its author
 * alone, or to its whole audience. A post that asks nobody gets no view row: `null`, never a row
 * kept back.
 */
export function createView(author, post, lookup, now = Date.now()) {
    const parsed = parsePostPayload('public:post', post.payload);
    if (parsed === null)
        return null;
    const setting = viewSettingOf(parsed);
    if (setting === 'none' || authorOf(parsed) === author.key)
        return null;
    const audience = setting === 'author' ? [authorOf(parsed)] : audienceOf(parsed);
    const refs = [...addressedBy(author, audience), entryRef('subject', post.id)];
    return write('public:view', author, refs, {}, lookup, now);
}
/**
 * A reaction by `author` to the row `input.subject`, addressed to `input.audience`: an emoji or a
 * word of at most `REACTION_MAX` code points. Throws `PostRefused` when the row fails its schema
 * or the subject is not a `public:` row this store holds.
 */
export function createReaction(author, input, lookup, now = Date.now()) {
    const refs = [...addressedBy(author, input.audience), entryRef('subject', input.subject)];
    return write('public:reaction', author, refs, { reaction: input.reaction }, lookup, now);
}
/**
 * A reshare by `author` of the row `input.subject` to `input.audience`, with optional words of
 * the resharer's own and the people it mentions. Throws `PostRefused` when the row fails its
 * schema or the subject is not a `public:` row this store holds.
 */
export function createReshare(author, input, lookup, now = Date.now()) {
    const refs = [
        ...addressedBy(author, input.audience),
        entryRef('subject', input.subject),
        ...(input.mentions ?? []).map((unit) => keyRef('mention', unit)),
    ];
    return write('public:reshare', author, refs, input.text === undefined ? {} : { text: input.text }, lookup, now);
}
/**
 * **A post's words, signed as a Nostr event, for the bridge that takes them outside the circle**
 * (founder, 2026-10-24; ADR-22 §5 as amended). The event is signed on the phone before this is
 * called (`@cosys/peer`'s `nostrTextNote` over `outwardText(post.text)`, or `nostrDeletion`);
 * this row only carries it, addressed to the bridge and about the post, and it goes nowhere else.
 */
export function createOutward(author, input, lookup, now = Date.now()) {
    return write('public:outward', author, [...addressedBy(author, [input.bridge]), entryRef('subject', input.post)], { event: input.event }, lookup, now);
}
/**
 * **The Nostr accounts whose public notes come in, for the bridge alone** (founder, 2026-10-24).
 * Keys only. A newer list supersedes the one before (`previous`), so the bridge always holds one.
 */
export function createFollows(author, input, lookup, now = Date.now()) {
    return write('public:follows', author, addressedBy(author, [input.bridge]), { keys: [...new Set(input.keys)].sort() }, lookup, now, input.previous ?? null);
}
/**
 * A profile by `author` (ADR-25 §3): a display name and optionally a picture, by the id of the one
 * attachment the profile will carry, shown to `input.audience`. A newer one names the one it
 * replaces (`previous`). Throws `PostRefused` for a name that is not one short line, or any field a
 * profile does not have.
 */
export function createProfile(author, input, lookup, now = Date.now()) {
    return write('public:profile', author, addressedBy(author, input.audience), { name: input.name, ...(input.picture === undefined ? {} : { picture: input.picture }) }, lookup, now, input.previous ?? null);
}
