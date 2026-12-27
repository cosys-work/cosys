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
const id = z.string().min(1).max(64);
const count = z.number().int().min(0).max(1_000_000);
const rowItem = z
    .object({
    node: z.literal('row'),
    id,
    depth: z.number().int().min(0).max(4),
    role: z.enum(['timeline', 'ancestor', 'focus', 'reply']),
    reply_to: id.optional(),
    quote_of: id.optional(),
    reposted_by: z.array(id).max(64).optional(),
    replies: count,
    reposts: count,
    quotes: count,
    reactions: z
        .array(z.object({ mark: z.string().min(1).max(64), count, mine: z.boolean() }).strict())
        .max(64),
    reposted: z.boolean(),
})
    .strict();
const missingItem = z
    .object({
    node: z.literal('missing'),
    id,
    depth: z.number().int().min(0).max(4),
    role: z.enum(['ancestor', 'focus']),
})
    .strict();
/** The `conversations` vocabulary's view, strict. */
export const conversationViewSchema = z
    .object({
    view: z.enum(['timeline', 'thread']),
    focus: id.optional(),
    items: z.array(z.union([rowItem, missingItem])).max(500),
})
    .strict();
/** The `conversations` vocabulary's suggestion, strict. */
export const conversationSuggestionSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('public:post'), reply_to: id }).strict(),
    z.object({ kind: z.literal('public:reshare'), subject: id, quote: z.boolean() }).strict(),
    z
        .object({
        kind: z.literal('public:reaction'),
        subject: id,
        mine: z.array(z.object({ mark: z.string().min(1).max(64), row: id }).strict()).max(64),
    })
        .strict(),
    z.object({ kind: z.literal('retract'), row: id, subject: id }).strict(),
]);
/**
 * A plugin's output as the app may use it: a view and a suggestion that pass their schemas and
 * name only rows and people the projection held, and only the reader's own repost of that post
 * where one is to be taken back; otherwise `null`.
 */
export function readConversations(output, projection) {
    const shown = new Set([
        ...projection.posts.map((p) => p.id),
        ...projection.reshares.filter((r) => r.quote).map((r) => r.id),
    ]);
    const people = new Set([
        ...projection.posts.map((p) => p.author),
        ...projection.reshares.map((r) => r.author),
    ]);
    // The reader's own reposts and reactions, each with the row it is about.
    const mineAbout = (rows) => new Map(rows.filter((row) => row.author === projection.me).map((row) => [row.id, row.subject]));
    const myReposts = mineAbout(projection.reshares.filter((r) => !r.quote));
    const myReactions = mineAbout(projection.reactions);
    const view = conversationViewSchema.safeParse(output.view);
    const viewOk = view.success &&
        view.data.items.every((item) => item.node === 'missing'
            ? !shown.has(item.id)
            : shown.has(item.id) && (item.reposted_by ?? []).every((key) => people.has(key)));
    const suggestion = conversationSuggestionSchema.safeParse(output.suggestion);
    const suggestionOk = suggestion.success &&
        (() => {
            const s = suggestion.data;
            switch (s.kind) {
                case 'public:post':
                    return shown.has(s.reply_to);
                case 'public:reshare':
                    return shown.has(s.subject);
                case 'public:reaction':
                    return shown.has(s.subject) && s.mine.every((m) => myReactions.get(m.row) === s.subject);
                case 'retract':
                    return myReposts.get(s.row) === s.subject;
            }
        })();
    return {
        view: viewOk ? view.data : null,
        suggestion: suggestionOk ? suggestion.data : null,
    };
}
