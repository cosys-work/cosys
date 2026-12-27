import type { SyncEntry } from '@cosys/record/row';
import { type PostLookup } from './gate.js';
import { type OutwardEvent, type ViewSetting, type Vote } from './schema.js';
/** The unit writing, and the device it writes from. */
export interface PostAuthor {
    /** The author's identity key, lowercase hex. */
    readonly key: string;
    /** The id of the install writing, recorded as the row's `deviceId`. */
    readonly deviceId: string;
}
/**
 * Thrown when a row of this modality cannot be written: it fails its kind's schema, would not fit
 * in one row, or does not pass the gate. No row is returned.
 */
export declare class PostRefused extends Error {
    readonly problems: readonly string[];
    /** A refusal carrying every reason found: schema messages, or the gate's `PostRefusal` codes. */
    constructor(problems: readonly string[]);
}
/**
 * A new post by `author` to `input.audience`, as a row in the author's log written from
 * `author.deviceId`. It may answer one row of this modality (`replyTo`), name people
 * (`mentions`) and name collaborators who may write new versions of it. The editing state is
 * left off, not refused, when the row would not carry it. Throws `PostRefused` when the row fails its schema, would not
 * fit in one row, or cites a row the gate refuses.
 */
export declare function createPost(author: PostAuthor, input: {
    readonly audience: readonly string[];
    readonly text: string;
    readonly replyTo?: string;
    readonly mentions?: readonly string[];
    readonly collaborators?: readonly string[];
    /** Who learns it was opened; nobody unless the author chooses (ADR-24 §7). */
    readonly views?: ViewSetting;
    /** Replies off for this post (ADR-24 §7; PLAN M30-5): a version 2 payload, downgraded for older phones. */
    readonly replies?: 'off';
    /** The editor's Yjs state, base64 (`postDocSchema`); left off when the row would not fit. */
    readonly doc?: string;
    /**
     * The bridge this post also goes outside the circle through (founder, 2026-10-24), by key.
     * Named on the post, so the circle sees it left; the words go there as `createOutward`.
     */
    readonly beyond?: string;
    /** The sha256 of each file the post carries, for the gate (PLAN M25-10). */
    readonly attachments?: readonly string[];
}, lookup: PostLookup, now?: number): SyncEntry;
/**
 * A new version of a post, by its author or a collaborator it names (ADR-24 §7). The row
 * supersedes the one it revises and keeps its author, audience, collaborators and view setting;
 * only the words and the editing state change. It is written under the reviser's own device, so
 * each version says who wrote it, and the original stays in the log as every superseded row does.
 * The earlier version's state is never carried over: it describes the earlier words.
 */
export declare function revisePost(writer: PostAuthor, post: Pick<SyncEntry, 'id' | 'payload'>, change: {
    readonly text: string;
    readonly doc?: string;
    /** The sha256 of each file this version adds, for the gate (PLAN M25-10). */
    readonly attachments?: readonly string[];
}, lookup: PostLookup, now?: number): SyncEntry;
/** A vote, addressed to the post's audience so its totals are theirs to see (ADR-24 §7). */
export declare function createVote(author: PostAuthor, input: {
    readonly post: Pick<SyncEntry, 'id' | 'payload'>;
    readonly vote: Vote;
}, lookup: PostLookup, now?: number): SyncEntry;
/**
 * That `author` opened a post, when the post asks to be told (ADR-24 §7): addressed to its author
 * alone, or to its whole audience. A post that asks nobody gets no view row: `null`, never a row
 * kept back.
 */
export declare function createView(author: PostAuthor, post: Pick<SyncEntry, 'id' | 'payload'>, lookup: PostLookup, now?: number): SyncEntry | null;
/**
 * A reaction by `author` to the row `input.subject`, addressed to `input.audience`: an emoji or a
 * word of at most `REACTION_MAX` code points. Throws `PostRefused` when the row fails its schema
 * or the subject is not a `public:` row this store holds.
 */
export declare function createReaction(author: PostAuthor, input: {
    readonly subject: string;
    readonly audience: readonly string[];
    readonly reaction: string;
}, lookup: PostLookup, now?: number): SyncEntry;
/**
 * A reshare by `author` of the row `input.subject` to `input.audience`, with optional words of
 * the resharer's own and the people it mentions. Throws `PostRefused` when the row fails its
 * schema or the subject is not a `public:` row this store holds.
 */
export declare function createReshare(author: PostAuthor, input: {
    readonly subject: string;
    readonly audience: readonly string[];
    readonly text?: string;
    readonly mentions?: readonly string[];
}, lookup: PostLookup, now?: number): SyncEntry;
/**
 * **A post's words, signed as a Nostr event, for the bridge that takes them outside the circle**
 * (founder, 2026-10-24; ADR-22 §5 as amended). The event is signed on the phone before this is
 * called (`@cosys/peer`'s `nostrTextNote` over `outwardText(post.text)`, or `nostrDeletion`);
 * this row only carries it, addressed to the bridge and about the post, and it goes nowhere else.
 */
export declare function createOutward(author: PostAuthor, input: {
    /** The post this is the words of, or the deletion of. */
    readonly post: string;
    /** The bridge, by key: the row's one audience. */
    readonly bridge: string;
    /** As `@cosys/peer` signs it; the schema holds it to `OutwardEvent`'s shape. */
    readonly event: Omit<OutwardEvent, 'kind' | 'tags'> & {
        readonly kind: number;
        readonly tags: readonly (readonly string[])[];
    };
}, lookup: PostLookup, now?: number): SyncEntry;
/**
 * **The Nostr accounts whose public notes come in, for the bridge alone** (founder, 2026-10-24).
 * Keys only. A newer list supersedes the one before (`previous`), so the bridge always holds one.
 */
export declare function createFollows(author: PostAuthor, input: {
    readonly bridge: string;
    readonly keys: readonly string[];
    readonly previous?: string;
}, lookup: PostLookup, now?: number): SyncEntry;
/**
 * A profile by `author` (ADR-25 §3): a display name and optionally a picture, by the id of the one
 * attachment the profile will carry, shown to `input.audience`. A newer one names the one it
 * replaces (`previous`). Throws `PostRefused` for a name that is not one short line, or any field a
 * profile does not have.
 */
export declare function createProfile(author: PostAuthor, input: {
    readonly audience: readonly string[];
    readonly name: string;
    readonly picture?: string;
    readonly previous?: string;
}, lookup: PostLookup, now?: number): SyncEntry;
