import { describe, expect, it } from 'vitest';

import { isRenderFormat, readRendering } from '../src/render.ts';

describe('the render vocabulary (M22-6)', () => {
  const sound = {
    kind: 'sound',
    duration_ms: 61_000,
    codec: 'mp3',
    channels: 2,
    sample_rate: 44_100,
  };
  const video = {
    kind: 'video',
    duration_ms: 5_000,
    codec: 'h264',
    width: 1280,
    height: 720,
    sound: true,
  };
  const pages = { kind: 'pages', total: 3, pages: [{ text: 'HbA1c' }, { text: '' }] };

  it('reads each kind for its own formats', () => {
    expect(readRendering(sound, 'audio/mpeg')).toEqual(sound);
    expect(readRendering(video, 'video/webm')).toEqual(video);
    expect(readRendering(pages, 'application/pdf')).toEqual(pages);
  });

  it('drops a rendering of the wrong kind for the file', () => {
    expect(readRendering(sound, 'video/mp4')).toBeNull();
    expect(readRendering(pages, 'audio/ogg')).toBeNull();
    expect(readRendering(video, 'application/pdf')).toBeNull();
  });

  it('drops a codec the players do not play, a label, and values past their bounds', () => {
    expect(readRendering({ ...sound, codec: 'midi' }, 'audio/mpeg')).toBeNull();
    expect(readRendering({ ...sound, title: 'Your results are bad' }, 'audio/mpeg')).toBeNull();
    expect(readRendering({ ...sound, duration_ms: 0 }, 'audio/mpeg')).toBeNull();
    expect(readRendering({ ...video, width: 100_000 }, 'video/mp4')).toBeNull();
    expect(readRendering({ ...pages, total: 1 }, 'application/pdf')).toBeNull();
    expect(readRendering({ ...pages, pages: [] }, 'application/pdf')).toBeNull();
    expect(readRendering(null, 'application/pdf')).toBeNull();
  });

  it('knows which media types a renderer may declare', () => {
    expect(isRenderFormat('application/pdf')).toBe(true);
    expect(isRenderFormat('image/png')).toBe(false);
    expect(isRenderFormat('toString')).toBe(false);
  });
});
