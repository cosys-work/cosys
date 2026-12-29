import { describe, expect, it } from 'vitest';

import { CLIP_MAX_BYTES, isSignedClip, readyClip } from '../src/clip.ts';
import { contains, FILMED_AT, taggedMp4 } from '../src/test-support/clip.ts';

/**
 * A clinician's clip, readied to sign (PLAN M27-4): read by the pinned media module, stripped by
 * its `cosys_strip` (SOMA's stripper), and described by what the signed row names.
 */
describe('a clinician’s clip', () => {
  it('comes back stripped of where and when it was filmed, the same length, with its facts', async () => {
    const original = taggedMp4();
    expect(contains(original, FILMED_AT)).toBe(true);
    const ready = await readyClip(original, 'video/mp4');
    if (!ready.ok) throw new Error(ready.refused);
    expect(ready.bytes.length).toBe(original.length);
    expect(contains(ready.bytes, FILMED_AT)).toBe(false);
    expect(ready.facts).toMatchObject({ mime: 'video/mp4', byteSize: original.length, durationMs: 61_500 });
    expect(ready.video).toMatchObject({ kind: 'video', codec: 'h264', width: 640, height: 360 });
    expect(isSignedClip(ready.bytes, ready.facts)).toBe(true);
    expect(isSignedClip(original, ready.facts)).toBe(false);
  });

  it('is refused when it is not a video the module reads whole, too large, or too long', async () => {
    expect(await readyClip(taggedMp4(), 'video/quicktime')).toEqual({ ok: false, refused: 'format' });
    expect(await readyClip(taggedMp4().slice(0, 60), 'video/mp4')).toEqual({ ok: false, refused: 'unreadable' });
    expect(await readyClip(new Uint8Array(CLIP_MAX_BYTES + 1), 'video/mp4')).toEqual({ ok: false, refused: 'size' });
    expect(await readyClip(taggedMp4(16 * 60_000), 'video/mp4')).toEqual({ ok: false, refused: 'length' });
  });
});
