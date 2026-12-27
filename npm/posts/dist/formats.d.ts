/**
 * The file formats a post may carry, and the check that tells them apart by their bytes.
 *
 * @module
 */
/**
 * What a post may carry (founder, 2026-10-22, ADR-24 §4 as amended): **any known and safe file
 * format**, decided by the bytes and not by the name or the type a sender declares. Safe means a
 * format a renderer displays without running anything in it: images, audio, video, PDF and plain
 * text. Nothing executable, no HTML, no SVG (it can carry script), no archive (it can carry
 * anything). A format outside this list is refused when the post is written.
 *
 * Whether the reader's app can show a format is a different question, the renderer's: a format
 * here with no renderer installed opens to a closed state that says so (TApp's `PostScreen`).
 */
export declare const POST_MEDIA_TYPES: {
    readonly 'image/jpeg': "image";
    readonly 'image/png': "image";
    readonly 'image/webp': "image";
    readonly 'image/gif': "image";
    readonly 'image/heic': "image";
    readonly 'audio/mpeg': "audio";
    readonly 'audio/mp4': "audio";
    readonly 'audio/ogg': "audio";
    readonly 'video/mp4': "video";
    readonly 'video/webm': "video";
    readonly 'application/pdf': "document";
    readonly 'text/plain': "text";
};
/** A media type a post may carry. */
export type PostMediaType = keyof typeof POST_MEDIA_TYPES;
/** The class of a format a post may carry: image, audio, video, document or text. */
export type PostContentClass = (typeof POST_MEDIA_TYPES)[PostMediaType];
/** The media type the bytes are, among the ones a post may carry, or `null`. */
export declare function sniffMediaType(bytes: Uint8Array): PostMediaType | null;
/** The content class a file is, when a post may carry it; `null` refuses it. */
export declare function postContentOf(bytes: Uint8Array): {
    readonly mediaType: PostMediaType;
    readonly content: PostContentClass;
} | null;
