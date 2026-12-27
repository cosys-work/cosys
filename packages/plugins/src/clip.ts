/**
 * A clinician's education clip, made ready to sign (ADR-20 §16 as amended 2026-11-02, the demo
 * build's call 2; PLAN M27-4). Nothing here is a second media stack: the clip is read by the core
 * media module (`MEDIA`, the same pinned bytes a post's video is read by) and stripped by the same
 * module's `cosys_strip`, which is SOMA's stripper (`cosys-media-strip`, ADR-25 §8).
 *
 * `readyClip` takes the file as the clinician chose it and answers the stripped bytes with what
 * the signed row will name about them (digest, size, type, length), or why it cannot be used. A
 * clip it cannot read whole, or cannot strip, is refused: it is never signed as it came.
 *
 * @module
 */
import { sha256Hex } from '@cosys/crypto/hash';

import { MEDIA } from './core.ts';
import { FILE_MAX, loadPlugin, MEMORY_MAX } from './host.ts';
import { HOST_MODULE } from './manifest.ts';
import { readRendering, type VideoRendering } from './render.ts';

/** The containers a clip may come in. */
export const CLIP_FORMATS = ['video/mp4', 'video/webm'] as const;
export type ClipFormat = (typeof CLIP_FORMATS)[number];

/** The largest clip: what the media module may be handed. */
export const CLIP_MAX_BYTES = FILE_MAX;
/** The longest clip, fifteen minutes: a leaflet's length in pictures, not a lecture. */
export const CLIP_MAX_MS = 15 * 60_000;

/** What the signed row names about a clip, so the phone can refuse bytes that are not these. */
export interface ClipFacts {
  readonly mime: ClipFormat;
  readonly sha256: string;
  readonly byteSize: number;
  readonly durationMs: number;
}

export type ClipRefusal =
  /** Not an MP4 or a WebM. */
  | 'format'
  /** Over `CLIP_MAX_BYTES`. */
  | 'size'
  /** The media module could not read it whole, or it is not a video. */
  | 'unreadable'
  /** Over `CLIP_MAX_MS`. */
  | 'length'
  /** The stripper refused it. */
  | 'strip';

export type ReadyClip =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly facts: ClipFacts; readonly video: VideoRendering }
  | { readonly ok: false; readonly refused: ClipRefusal };

const isClipFormat = (mime: string): mime is ClipFormat => (CLIP_FORMATS as readonly string[]).includes(mime);

/** The clip's description from the media module, or null when it cannot be read whole. */
async function describe(bytes: Uint8Array, mime: ClipFormat): Promise<VideoRendering | null> {
  const plugin = await loadPlugin(MEDIA.module(), MEDIA.manifest);
  const { rendered } = plugin.call({ type: 'render' }, {}, { mediaType: mime, bytes });
  const read = readRendering(rendered, mime);
  return read?.kind === 'video' ? read : null;
}

interface StripExports {
  readonly memory: WebAssembly.Memory;
  cosys_alloc(len: number): number;
  cosys_strip(ptr: number, len: number): number;
}

/**
 * The clip with its metadata overwritten, through the pinned module's `cosys_strip`, or null. The
 * module is checked against `MEDIA`'s pins by `loadPlugin` first; it is given no import that does
 * anything, since stripping reads and writes only its own memory.
 */
async function strip(bytes: Uint8Array): Promise<Uint8Array | null> {
  // The pins and the imports, checked exactly as for a rendering.
  await loadPlugin(MEDIA.module(), MEDIA.manifest);
  const module = await WebAssembly.compile(MEDIA.module().slice());
  const inert: Record<string, () => number> = {};
  for (const wanted of WebAssembly.Module.imports(module)) inert[wanted.name] = () => -1;
  const exports = new WebAssembly.Instance(module, { [HOST_MODULE]: inert }).exports as unknown as StripExports;
  if (typeof exports.cosys_strip !== 'function') return null;
  try {
    const ptr = exports.cosys_alloc(bytes.length);
    if (ptr <= 0 || ptr + bytes.length > exports.memory.buffer.byteLength || exports.memory.buffer.byteLength > MEMORY_MAX) return null;
    new Uint8Array(exports.memory.buffer).set(bytes, ptr);
    if (exports.cosys_strip(ptr, bytes.length) !== 0) return null;
    return new Uint8Array(exports.memory.buffer).slice(ptr, ptr + bytes.length);
  } catch {
    return null;
  }
}

/** The clip as it will be signed, or why it will not be (the module note). */
export async function readyClip(bytes: Uint8Array, mime: string): Promise<ReadyClip> {
  if (!isClipFormat(mime)) return { ok: false, refused: 'format' };
  if (bytes.length > CLIP_MAX_BYTES) return { ok: false, refused: 'size' };
  const before = await describe(bytes, mime);
  if (before === null) return { ok: false, refused: 'unreadable' };
  if (before.duration_ms > CLIP_MAX_MS) return { ok: false, refused: 'length' };
  const stripped = await strip(bytes);
  if (stripped === null) return { ok: false, refused: 'strip' };
  // Read again: what is signed is what the phone will play, so it has to read the same.
  const after = await describe(stripped, mime);
  if (after === null || after.duration_ms !== before.duration_ms) return { ok: false, refused: 'strip' };
  return {
    ok: true,
    bytes: stripped,
    video: after,
    facts: { mime, sha256: sha256Hex(stripped), byteSize: stripped.length, durationMs: after.duration_ms },
  };
}

/** Whether `bytes` are the clip `facts` name: the phone's check before it plays anything. */
export function isSignedClip(bytes: Uint8Array, facts: Pick<ClipFacts, 'sha256' | 'byteSize'>): boolean {
  return bytes.length === facts.byteSize && sha256Hex(bytes) === facts.sha256;
}
