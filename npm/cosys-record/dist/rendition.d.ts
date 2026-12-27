/**
 * **The preview rendition: a small picture of an image attachment that fits the mailbox**
 * (founder, 2026-10-30; ADR-15 §5 as amended; PLAN M26-4).
 *
 * The mailbox carries no attachment bytes and caps a deposit at 96 KiB, so a photograph posted to
 * a cohort member the patient has no direct session with stays behind until one runs. What crosses
 * instead is a rendition: **640 px on the long edge, JPEG, under 70 KB before base64, with no EXIF
 * or other metadata**, derived at capture for image attachments only and deposited beside the row
 * as its own frame. The receiver shows it until the full file arrives over the direct path, which
 * replaces it. A file that is not an image sends no rendition.
 *
 * This module is the rule, and the rule only: the sizes, the quality ladder an encoder walks down
 * until a rendition fits, the check a rendition passes before it is kept or sent
 * (`renditionProblems`), and a byte-level strip of JPEG metadata (`stripJpegMetadata`), so a
 * photograph's GPS position cannot ride along whatever encoder made it. Encoding is the
 * platform's (the phone uses `expo-image-manipulator`); nothing here decodes a picture.
 *
 * @module
 */
/** The long edge, in pixels. A smaller image is not enlarged. */
export declare const RENDITION_LONG_EDGE = 640;
/** The most bytes a rendition may be, before the mailbox's base64. */
export declare const RENDITION_MAX_BYTES: number;
/** What every rendition is. */
export declare const RENDITION_MIME = "image/jpeg";
/**
 * Qualities to try, highest first, until the rendition fits `RENDITION_MAX_BYTES`. At 640 px a
 * phone photograph fits at the first or second; the floor exists for a picture of fine texture
 * (a lab report's small print), and one that does not fit at the last is not sent.
 */
export declare const RENDITION_QUALITIES: readonly number[];
/** The image types a rendition is made from. Anything else sends none. */
export declare const RENDITION_SOURCES: readonly string[];
/** Whether an attachment of this type gets a rendition. */
export declare function hasRendition(mime: string): boolean;
/** The size a rendition of a `width` × `height` image is made at: the long edge at most 640. */
export declare function renditionSize(width: number, height: number): {
    readonly width: number;
    readonly height: number;
};
/** The pixel size a JPEG declares, or null when it is not one. */
export declare function jpegSize(bytes: Uint8Array): {
    readonly width: number;
    readonly height: number;
} | null;
/** Whether a JPEG carries no metadata segment: no EXIF, no XMP, no ICC profile, no comment. */
export declare function isMetadataFree(bytes: Uint8Array): boolean;
/**
 * The same JPEG without its metadata segments, the picture untouched. Throws when the bytes are
 * not a JPEG this can read, rather than passing them through unchecked.
 */
export declare function stripJpegMetadata(bytes: Uint8Array): Uint8Array;
/** Why a rendition may not be kept or sent: each rule it breaks, or none. */
export type RenditionProblem = 'not_jpeg' | 'too_large' | 'too_wide' | 'metadata';
/** The rules a rendition passes on both sides: the sender's before it deposits, the receiver's before it keeps. */
export declare function renditionProblems(bytes: Uint8Array): readonly RenditionProblem[];
