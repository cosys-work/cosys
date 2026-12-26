/**
 * The `render` vocabulary (ADR-21 §7, *Built from 2026-10-25*; ADR-24 §7; PLAN M22-6): what a
 * renderer may make of the one file it was handed, and the check the app holds it to.
 *
 * **A renderer checks and describes; the app shows.** For a sound or a video it reads the file's
 * container, refuses one that is malformed, and says how long it is, how large and in which codec;
 * the app then plays the file with its own player and its own controls (founder, 2026-10-25). For
 * a PDF it reads each page's text, which the app shows beside the pages its own rasteriser draws.
 * Nothing in a rendering is a label: the app's words name what it is, and the only text from a
 * renderer the screen shows is a document's own, said to be read from the file.
 *
 * **What fails the check is dropped silently**, as every plugin output is (AGENTS.md rule 7): a
 * rendering of the wrong kind for the file, a codec outside the lists below, a length or a size
 * past their bounds. The file then shows its closed state, as it does with no renderer at all.
 *
 * @module
 */
import { z } from 'zod';

import type { RenderFormat } from './manifest.ts';

/** What the app sends a renderer, with the file. */
export interface RenderEvent {
  readonly type: 'render';
}

/** The codecs the app's players play; a rendering naming another is not drawn. */
export const SOUND_CODECS = ['mp3', 'aac', 'opus', 'vorbis'] as const;
/** The video codecs a renderer may name. */
export const VIDEO_CODECS = ['h264', 'h265', 'vp8', 'vp9', 'av1'] as const;

/** A day: no post carries a longer recording. */
const DURATION_MAX = 24 * 3_600_000;
/** Pages of a document shown, at most, and the text of each. */
export const PAGES_SHOWN = 100;
/** The most text kept of one page, in characters. */
export const PAGE_TEXT_MAX = 20_000;

const duration = z.number().int().min(1).max(DURATION_MAX);

const soundSchema: z.ZodType<SoundRendering> = z
  .object({
    kind: z.literal('sound'),
    duration_ms: duration,
    codec: z.enum(SOUND_CODECS),
    channels: z.number().int().min(1).max(8),
    sample_rate: z.number().int().min(8_000).max(192_000),
  })
  .strict();

const videoSchema: z.ZodType<VideoRendering> = z
  .object({
    kind: z.literal('video'),
    duration_ms: duration,
    codec: z.enum(VIDEO_CODECS),
    width: z.number().int().min(16).max(8_192),
    height: z.number().int().min(16).max(8_192),
    /** Whether it carries a sound track the player will play. */
    sound: z.boolean(),
  })
  .strict();

const pagesSchema: z.ZodType<PagesRendering> = z
  .object({
    kind: z.literal('pages'),
    /** How many pages the document has, which may be more than are given. */
    total: z.number().int().min(1).max(100_000),
    pages: z
      .array(z.object({ text: z.string().max(PAGE_TEXT_MAX) }).strict())
      .min(1)
      .max(PAGES_SHOWN),
  })
  .strict()
  .refine((rendering) => rendering.pages.length <= rendering.total, {
    message: 'more pages than the document has',
  });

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
  pages: { text: string }[];
}

/** Any renderer's output, as the app may use it. */
export type Rendering = SoundRendering | VideoRendering | PagesRendering;

/** The kind of rendering each format must come back as. */
const KIND_OF: Readonly<Record<RenderFormat, Rendering['kind']>> = {
  'audio/mpeg': 'sound',
  'audio/mp4': 'sound',
  'audio/ogg': 'sound',
  'video/mp4': 'video',
  'video/webm': 'video',
  'application/pdf': 'pages',
};

/**
 * A renderer's output, checked against the format of the file it was handed: the rendering when
 * it is the right kind and in its bounds, `null` for anything else.
 */
export function readRendering(output: unknown, format: RenderFormat): Rendering | null {
  const kind = KIND_OF[format];
  const schema = kind === 'sound' ? soundSchema : kind === 'video' ? videoSchema : pagesSchema;
  const parsed = schema.safeParse(output);
  return parsed.success ? parsed.data : null;
}

/** Whether a media type is one a renderer may declare. */
export function isRenderFormat(mediaType: string): mediaType is RenderFormat {
  return Object.hasOwn(KIND_OF, mediaType);
}
