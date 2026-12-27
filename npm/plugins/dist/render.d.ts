import type { RenderFormat } from './manifest.js';
/** What the app sends a renderer, with the file. */
export interface RenderEvent {
    readonly type: 'render';
}
/** The codecs the app's players play; a rendering naming another is not drawn. */
export declare const SOUND_CODECS: readonly ["mp3", "aac", "opus", "vorbis"];
/** The video codecs a renderer may name. */
export declare const VIDEO_CODECS: readonly ["h264", "h265", "vp8", "vp9", "av1"];
/** Pages of a document shown, at most, and the text of each. */
export declare const PAGES_SHOWN = 100;
/** The most text kept of one page, in characters. */
export declare const PAGE_TEXT_MAX = 20000;
/** A sound's description: its length, codec, channels and rate. */
export interface SoundRendering {
    kind: 'sound';
    duration_ms: number;
    codec: (typeof SOUND_CODECS)[number];
    channels: number;
    sample_rate: number;
}
/** A video's description: its length, codec, size and whether it has sound. */
export interface VideoRendering {
    kind: 'video';
    duration_ms: number;
    codec: (typeof VIDEO_CODECS)[number];
    width: number;
    height: number;
    /** Whether it carries a sound track the player will play. */
    sound: boolean;
}
/** A document's description: how many pages it has, and the text of those given. */
export interface PagesRendering {
    kind: 'pages';
    /** How many pages the document has, which may be more than are given. */
    total: number;
    pages: {
        text: string;
    }[];
}
/** Any renderer's output, as the app may use it. */
export type Rendering = SoundRendering | VideoRendering | PagesRendering;
/**
 * A renderer's output, checked against the format of the file it was handed: the rendering when
 * it is the right kind and in its bounds, `null` for anything else.
 */
export declare function readRendering(output: unknown, format: RenderFormat): Rendering | null;
/** Whether a media type is one a renderer may declare. */
export declare function isRenderFormat(mediaType: string): mediaType is RenderFormat;
