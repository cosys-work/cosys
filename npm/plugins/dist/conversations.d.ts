/**
 * The `conversations` vocabulary (ADR-21 §7; ADR-24 §6, §7): the views and suggestions a plugin
 * that shows replies, reposts and reactions may produce, and the projection it reads.
 *
 * **A view names rows; the app draws them.** An item is a row id with its place in the view (its
 * depth in a thread, who reposted it) and the totals shown on it. The words, the author's name,
 * the photographs and every label are the app's, drawn by its own cards from its own record, so a
 * plugin never puts text on the screen the app's rules did not see (ADR-09 §B; AGENTS.md rule 16).
 *
 * **Nothing it names may be outside what it was given.** `readConversations` drops an item, a
 * repost's author or a suggestion naming a row or a person the projection did not hold, so a
 * plugin cannot make the app look a row up by an id it invented. Whatever fails is dropped
 * silently and the screen shows what the app has without it (AGENTS.md rule 7).
 *
 * @module
 */
import { z } from 'zod';
/** One post in the `posts` projection: shape only, never its words (`manifest.ts`). */
export interface ProjectedPost {
    readonly id: string;
    readonly author: string;
    /** Milliseconds: the plugin has no clock and a time with an offset does not sort as text. */
    readonly at: number;
    readonly reply_to?: string;
}
/** One reshare in the `posts` projection: who, when, of what, and whether it quotes. */
export interface ProjectedReshare {
    readonly id: string;
    readonly author: string;
    readonly at: number;
    readonly subject: string;
    /** A reshare with words of the resharer's own. */
    readonly quote: boolean;
}
/** One reaction in the `posts` projection: who, on what, and the mark. */
export interface ProjectedReaction {
    readonly id: string;
    readonly author: string;
    readonly subject: string;
    readonly mark: string;
}
/** The `posts` projection: what a conversations plugin reads, and all it reads. */
export interface PostsProjection {
    readonly me: string;
    readonly posts: readonly ProjectedPost[];
    readonly reshares: readonly ProjectedReshare[];
    readonly reactions: readonly ProjectedReaction[];
}
/** What the app sends a conversations plugin: a view to describe, or an action on a post. */
export type ConversationEvent = {
    readonly type: 'timeline';
} | {
    readonly type: 'thread' | 'reply' | 'repost' | 'quote' | 'react';
    readonly post: string;
};
/** A row in a view: a post or quote by id, where it sits in the thread, and its totals. */
export interface ConversationRow {
    node: 'row';
    id: string;
    depth: number;
    role: 'timeline' | 'ancestor' | 'focus' | 'reply';
    reply_to?: string | undefined;
    quote_of?: string | undefined;
    reposted_by?: string[] | undefined;
    replies: number;
    reposts: number;
    quotes: number;
    reactions: {
        mark: string;
        count: number;
        mine: boolean;
    }[];
    reposted: boolean;
}
/** A row the thread names and the projection does not hold. */
export interface ConversationMissing {
    node: 'missing';
    id: string;
    depth: number;
    role: 'ancestor' | 'focus';
}
/** One item of a view. */
export type ConversationItem = ConversationRow | ConversationMissing;
/** A conversations view: a timeline, or one thread around its focus. */
export interface ConversationView {
    view: 'timeline' | 'thread';
    focus?: string | undefined;
    items: ConversationItem[];
}
/** The `conversations` vocabulary's view, strict. */
export declare const conversationViewSchema: z.ZodType<ConversationView>;
/** What a conversations plugin may suggest: the form the app opens, never a row written. */
export type ConversationSuggestion = {
    kind: 'public:post';
    reply_to: string;
} | {
    kind: 'public:reshare';
    subject: string;
    quote: boolean;
} | {
    kind: 'public:reaction';
    subject: string;
    mine: {
        mark: string;
        row: string;
    }[];
} | {
    kind: 'retract';
    row: string;
    subject: string;
};
/** The `conversations` vocabulary's suggestion, strict. */
export declare const conversationSuggestionSchema: z.ZodType<ConversationSuggestion>;
/**
 * A plugin's output as the app may use it: a view and a suggestion that pass their schemas and
 * name only rows and people the projection held, and only the reader's own repost of that post
 * where one is to be taken back; otherwise `null`.
 */
export declare function readConversations(output: {
    readonly view: unknown;
    readonly suggestion: unknown;
}, projection: PostsProjection): {
    readonly view: ConversationView | null;
    readonly suggestion: ConversationSuggestion | null;
};
