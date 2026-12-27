/**
 * What a reader needs from a post's Markdown without an editor (founder, 2026-10-22): which of
 * its files the words show, and the words with the markup taken out.
 *
 * **A photograph in the words names one of the post's own files**: `![](attachment:<id>)`, the
 * id of an attachment of this post or of an earlier version of it. A reader resolves the id among
 * that post's files and nowhere else, so words naming any other file in the record show nothing:
 * the gate's rule that a post carries its own attachments only (ADR-24 §3) holds for the words as
 * well as for the rows. Any other image address is not shown at all, which is also what keeps a
 * reader from fetching one (AGENTS.md rule 2).
 *
 * @module
 */
/** The scheme of an image address that names one of the post's own files. */
export declare const ATTACHMENT_SCHEME = "attachment:";
/** The markup for a photograph of this post, as the editor writes it. */
export declare function photoMarkdown(id: string): string;
/** The attachment id an image address names, or `null` for any other address. */
export declare function attachmentIdOf(src: string): string | null;
/** The ids of the files the words show, in order, each once. */
export declare function attachmentRefsOf(markdown: string): readonly string[];
/**
 * The words without their markup, for a card's excerpt and for what a screen reader says about
 * a card. Not a Markdown parser: it removes what GitHub-flavoured Markdown adds around the words
 * line by line, and leaves anything it does not recognise as typed.
 */
export declare function plainTextOf(markdown: string): string;
/**
 * A post's words as they go outside the circle (founder, 2026-10-24: text only): every
 * photograph's markup taken out, and the blank lines it leaves folded, so a Nostr reader sees
 * the words and no address that leads nowhere.
 */
export declare function outwardText(markdown: string): string;
