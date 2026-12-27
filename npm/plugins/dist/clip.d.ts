import { type VideoRendering } from './render.js';
/** The containers a clip may come in. */
export declare const CLIP_FORMATS: readonly ["video/mp4", "video/webm"];
export type ClipFormat = (typeof CLIP_FORMATS)[number];
/** The largest clip: what the media module may be handed. */
export declare const CLIP_MAX_BYTES: number;
/** The longest clip, fifteen minutes: a leaflet's length in pictures, not a lecture. */
export declare const CLIP_MAX_MS: number;
/** What the signed row names about a clip, so the phone can refuse bytes that are not these. */
export interface ClipFacts {
    readonly mime: ClipFormat;
    readonly sha256: string;
    readonly byteSize: number;
    readonly durationMs: number;
}
export type ClipRefusal = 
/** Not an MP4 or a WebM. */
'format'
/** Over `CLIP_MAX_BYTES`. */
 | 'size'
/** The media module could not read it whole, or it is not a video. */
 | 'unreadable'
/** Over `CLIP_MAX_MS`. */
 | 'length'
/** The stripper refused it. */
 | 'strip';
export type ReadyClip = {
    readonly ok: true;
    readonly bytes: Uint8Array;
    readonly facts: ClipFacts;
    readonly video: VideoRendering;
} | {
    readonly ok: false;
    readonly refused: ClipRefusal;
};
/** The clip as it will be signed, or why it will not be (the module note). */
export declare function readyClip(bytes: Uint8Array, mime: string): Promise<ReadyClip>;
/** Whether `bytes` are the clip `facts` name: the phone's check before it plays anything. */
export declare function isSignedClip(bytes: Uint8Array, facts: Pick<ClipFacts, 'sha256' | 'byteSize'>): boolean;
