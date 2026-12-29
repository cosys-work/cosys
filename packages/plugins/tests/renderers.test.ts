import { describe, expect, it } from 'vitest';

import { coreRendererFor, MEDIA, PDF } from '../src/core.ts';
import { loadPlugin } from '../src/host.ts';
import { readRendering } from '../src/render.ts';

/**
 * The two core renderers, as the app runs them: the real modules, through the host, their output
 * through the vocabulary's check (M22-6). Their readers are tested in Rust; this is the ABI.
 */

const text = (s: string) => new TextEncoder().encode(s);

/** Five MPEG-1 layer III frames at 128 kb/s, 44.1 kHz, joint stereo. */
function mp3(): Uint8Array {
  const frame = new Uint8Array(417);
  frame.set([0xff, 0xfb, 0x90, 0x44]);
  const out = new Uint8Array(417 * 5);
  for (let i = 0; i < 5; i += 1) out.set(frame, i * 417);
  return out;
}

function pdf(content: string): Uint8Array {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Contents 4 0 R >>\nendobj\n',
    `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`,
  ];
  return text(`%PDF-1.4\n${objects.join('')}trailer\n<< /Root 1 0 R >>\n%%EOF\n`);
}

describe('the core renderers', () => {
  it('describes a sound for the app to play', async () => {
    const plugin = await loadPlugin(MEDIA.module(), MEDIA.manifest);
    const { rendered } = plugin.call(
      { type: 'render' },
      {},
      { mediaType: 'audio/mpeg', bytes: mp3() },
    );
    expect(readRendering(rendered, 'audio/mpeg')).toEqual({
      kind: 'sound',
      duration_ms: 130,
      codec: 'mp3',
      channels: 2,
      sample_rate: 44_100,
    });
  });

  it('reads a PDF page’s text', async () => {
    const plugin = await loadPlugin(PDF.module(), PDF.manifest);
    const file = pdf('BT /F1 12 Tf 72 700 Td (Fasting 5.4) Tj ET');
    const { rendered } = plugin.call(
      { type: 'render' },
      {},
      { mediaType: 'application/pdf', bytes: file },
    );
    expect(readRendering(rendered, 'application/pdf')).toEqual({
      kind: 'pages',
      total: 1,
      pages: [{ text: 'Fasting 5.4' }],
    });
  });

  it('renders nothing for a file it cannot read, or one of a format it does not declare', async () => {
    const media = await loadPlugin(MEDIA.module(), MEDIA.manifest);
    expect(
      media.call({ type: 'render' }, {}, { mediaType: 'audio/mpeg', bytes: text('no') }).rendered,
    ).toBeNull();
    expect(
      media.call(
        { type: 'render' },
        {},
        { mediaType: 'application/pdf', bytes: pdf('BT (x) Tj ET') },
      ).rendered,
    ).toBeNull();
  });

  it('names the renderer the build has for each format, and none for the rest', () => {
    expect(coreRendererFor('video/webm')).toBe(MEDIA);
    expect(coreRendererFor('application/pdf')).toBe(PDF);
    expect(coreRendererFor('image/png')).toBeNull();
  });
});
