/**
 * What a post, a reaction and a reshare say (ADR-24 §1, Accepted 2026-10-22).
 *
 * Each writes its `refs` explicitly (ADR-23 §2): a kind added after that ADR names what it joins
 * in its payload rather than in fields a derivation has to know. Every one names **one author** (a
 * unit's key) and **at least one audience** (unit keys: a person, or a cohort, which is a unit
 * too; ADR-24 §2, founder F4). A post may answer one row (`reply_to`) and name people
 * (`mention`); a reaction and a reshare are about one row (`subject`). Whether the rows they cite
 * are posts is the gate's question (`gate.ts`), because a payload cannot see what an id names.
 *
 * **One row is at most 64 KiB on the wire** (`@cosys/record/row`), so a post is bounded by that
 * and not by a count of its own: `POST_TEXT_MAX` leaves room for the refs, and `createPost`
 * refuses a payload that would not fit. A longer text is several posts.
 *
 * @module
 */
import { incidenceSchema } from '@cosys/record/refs';
import { z } from 'zod';
import './kinds.js';
import { type PostKind } from './kinds.js';
/** The longest a post's or a reshare's words may be, in UTF-16 code units. */
export declare const POST_TEXT_MAX = 32000;
/**
 * A reaction is a mark, not a message: any Unicode emoji, or a word (founder, 2026-10-22, ADR-24
 * call 3). Free, not a closed set. Counted in code points, not UTF-16 units, so the longest emoji
 * sequences (a kiss with two skin tones is ten code points and fifteen units) fit with room.
 */
export declare const REACTION_MAX = 16;
/** The serialised payload a row may carry (`jsonText` in `@cosys/record/row`). */
export declare const PAYLOAD_MAX: number;
declare const refs: z.ZodArray<typeof incidenceSchema>;
/**
 * Who learns that a post was opened (founder, 2026-10-22, ADR-24 §7): nobody, the author, or the
 * whole audience. Each post chooses; nobody is the default, and a post written before the setting
 * existed reads as nobody.
 */
export declare const VIEW_SETTINGS: readonly ["none", "author", "audience"];
/** One of `VIEW_SETTINGS`. */
export type ViewSetting = (typeof VIEW_SETTINGS)[number];
/**
 * A post's editing state (founder, 2026-10-22, ADR-24 §7): the Yjs document its editor last held,
 * as a base64 update, so that versions written apart by the author and a collaborator merge when
 * either opens the post again instead of the later one winning. Opaque here; only an editor reads
 * it. Optional, because the words are the post: a version too long to carry both is written
 * without it (`createPost`), and an editor that finds none starts from the words.
 */
export declare const postDocSchema: z.ZodString;
/**
 * The words of a post are **GitHub-flavoured Markdown** (founder, 2026-10-22): headings, emphasis,
 * lists and task lists, quotes, tables, code, links, and photographs as `![](attachment:<id>)`
 * naming one of the post's own files (`markdown.ts`). A post written before that is plain text,
 * which reads the same as Markdown with nothing marked up.
 */
export declare const postPayloadSchema: z.ZodObject<{
    refs: typeof refs;
    text: z.ZodString;
    views: z.ZodOptional<z.ZodEnum<z.core.util.ToEnum<ViewSetting>>>;
    doc: z.ZodOptional<z.ZodString>;
    v: z.ZodOptional<z.ZodLiteral<2>>;
    replies: z.ZodOptional<z.ZodLiteral<'off'>>;
}, z.core.$strict>;
/**
 * A reaction's payload: its refs, with one `subject`, and the mark, at most `REACTION_MAX` code
 * points.
 */
export declare const reactionPayloadSchema: z.ZodObject<{
    refs: typeof refs;
    reaction: z.ZodString;
}, z.core.$strict>;
/**
 * A reshare's payload: its refs, with one `subject` and any mentions, and optional words of its
 * own.
 */
export declare const resharePayloadSchema: z.ZodObject<{
    refs: typeof refs;
    text: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
/** Up or down, on one row of this modality. A changed mind is a supersede, as for every row. */
export declare const VOTES: readonly ["up", "down"];
/** One of `VOTES`. */
export type Vote = (typeof VOTES)[number];
/** A vote's payload: its refs, with one `subject`, and the vote. */
export declare const votePayloadSchema: z.ZodObject<{
    refs: typeof refs;
    vote: z.ZodEnum<z.core.util.ToEnum<Vote>>;
}, z.core.$strict>;
/** That its author opened one post, addressed to whoever that post says learns it. */
export declare const viewPayloadSchema: z.ZodObject<{
    refs: typeof refs;
}, z.core.$strict>;
/**
 * A signed NIP-01 event, by shape (founder, 2026-10-24; ADR-22 §5). Its signature is checked by
 * the bridge, which holds `@cosys/peer`'s verifier; here only what it may carry: a text note with
 * no tags, or a deletion request naming events by id.
 */
export declare const outwardEventSchema: z.ZodObject<{
    id: z.ZodString;
    pubkey: z.ZodString;
    created_at: z.ZodInt;
    kind: z.ZodUnion<readonly [z.ZodLiteral<1>, z.ZodLiteral<5>]>;
    tags: z.ZodArray<z.ZodArray<z.ZodString>>;
    content: z.ZodString;
    sig: z.ZodString;
}, z.core.$strict>;
/** One `outwardEventSchema` event. */
export type OutwardEvent = z.infer<typeof outwardEventSchema>;
/** An outward row's payload: its refs, about one post, and the event. */
export declare const outwardPayloadSchema: z.ZodObject<{
    refs: typeof refs;
    event: typeof outwardEventSchema;
}, z.core.$strict>;
/** The most Nostr accounts one list follows. */
export declare const FOLLOWS_MAX = 512;
/**
 * Who the bridge brings public notes in from, for this person (founder, 2026-10-24; ADR-22 §5):
 * Nostr keys, x-only hex, **and nothing else**. Not a name, not whether a key is family, a cohort
 * member or added by hand: the bridge learns which public accounts a person follows, which Nostr
 * already shows, and nothing about the circle. Its refs are the author and the bridge.
 */
export declare const followsPayloadSchema: z.ZodObject<{
    refs: typeof refs;
    keys: z.ZodArray<z.ZodString>;
}, z.core.$strict>;
/** A follows row's payload. */
export type FollowsPayload = z.infer<typeof followsPayloadSchema>;
/** The longest display name, in code points. */
export declare const DISPLAY_NAME_MAX = 64;
/**
 * A profile's payload (ADR-25 §3, Accepted 2026-10-30): its refs (the author, and who sees it),
 * the display name the person chose, and optionally a picture, by the id of the one attachment the
 * profile carries. **No other field**, and none for a legal name: the strict object refuses one.
 * A name is one line of printable text.
 */
export declare const profilePayloadSchema: z.ZodObject<{
    refs: typeof refs;
    name: z.ZodString;
    picture: z.ZodOptional<z.ZodString>;
}, z.core.$strict>;
/** A profile's payload. */
export type ProfilePayload = z.infer<typeof profilePayloadSchema>;
/** Each kind's payload schema, by kind. */
export declare const POST_PAYLOAD_SCHEMAS: {
    readonly 'public:post': typeof postPayloadSchema;
    readonly 'public:reaction': typeof reactionPayloadSchema;
    readonly 'public:reshare': typeof resharePayloadSchema;
    readonly 'public:vote': typeof votePayloadSchema;
    readonly 'public:view': typeof viewPayloadSchema;
    readonly 'public:outward': typeof outwardPayloadSchema;
    readonly 'public:follows': typeof followsPayloadSchema;
    readonly 'public:profile': typeof profilePayloadSchema;
};
/** A post's payload, as parsed. */
export type PostPayload = z.infer<typeof postPayloadSchema>;
/** A reaction's payload, as parsed. */
export type ReactionPayload = z.infer<typeof reactionPayloadSchema>;
/** A reshare's payload, as parsed. */
export type ResharePayload = z.infer<typeof resharePayloadSchema>;
/** A vote's payload, as parsed. */
export type VotePayload = z.infer<typeof votePayloadSchema>;
/** A view's payload, as parsed. */
export type ViewPayload = z.infer<typeof viewPayloadSchema>;
/** The payload of any kind of this modality. */
/** An outward row's payload. */
export type OutwardPayload = z.infer<typeof outwardPayloadSchema>;
/** The payload of any kind of this modality. */
export type AnyPostPayload = PostPayload | ReactionPayload | ResharePayload | VotePayload | ViewPayload | OutwardPayload | FollowsPayload | ProfilePayload;
/** The payload of a row of this modality, or null when it is not one this kind may carry. */
export declare function parsePostPayload(kind: PostKind, payload: string): AnyPostPayload | null;
/** Who wrote it. */
export declare function authorOf(payload: AnyPostPayload): string;
/** The units it is for. */
export declare function audienceOf(payload: AnyPostPayload): readonly string[];
/** The rows it cites: the one it answers, or the one it is about. */
export declare function citesOf(payload: AnyPostPayload): readonly string[];
/** The units a post names as collaborators: who besides its author may write a new version. */
export declare function collaboratorsOf(payload: AnyPostPayload): readonly string[];
/**
 * Whether `writer` may write a new version of `post` (founder, 2026-10-22, ADR-24 §7): its author
 * or a collaborator it names. Each version is signed by whoever wrote it and the original is kept,
 * as every supersede keeps it; a collaborator cannot change who the post is for or who may edit
 * it, so the audience and the collaborators of the new version must be the old one's.
 */
export declare function mayRevise(post: PostPayload, revision: PostPayload, writer: string): boolean;
/** Who learns a post was opened, defaulting to nobody. */
export declare function viewSettingOf(post: PostPayload): ViewSetting;
export {};
