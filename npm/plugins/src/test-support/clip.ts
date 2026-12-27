/**
 * A small MP4 assembled box by box, for the clip's tests (PLAN M27-4) here and in the apps: a
 * moov with an mvhd, one video track, and the metadata a phone's camera leaves behind (a `udta`
 * naming where it was filmed, and the creation time in the mvhd), so a test can see both go.
 * The same shapes the media module's own Rust tests build.
 *
 * @module
 */
const enc = new TextEncoder();

function be32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function bx(kind: string, content: Uint8Array | number[]): number[] {
  return [...be32(content.length + 8), ...enc.encode(kind), ...content];
}

/** Where the clip was filmed, as a camera writes it: what the stripper removes. */
export const FILMED_AT = '+27.7172+085.3240/';

/** An MP4 of `durationMs`, 640 by 360, h264, carrying `FILMED_AT` and a creation time. */
export function taggedMp4(durationMs = 61_500): Uint8Array {
  const mvhd = bx('mvhd', [0, 0, 0, 0, ...be32(3_900_000_000), ...be32(3_900_000_000), ...be32(1000), ...be32(durationMs), ...new Array(80).fill(0)]);
  const hdlr = [0, 0, 0, 0, 0, 0, 0, 0, ...enc.encode('vide'), ...new Array(12).fill(0)];
  const entry = [...new Array(24).fill(0), 0x02, 0x80, 0x01, 0x68, ...new Array(50).fill(0)];
  const stsd = [0, 0, 0, 0, 0, 0, 0, 1, ...bx('avc1', entry)];
  const trak = bx('trak', bx('mdia', [...bx('hdlr', hdlr), ...bx('minf', bx('stbl', bx('stsd', stsd)))]));
  const udta = bx('udta', bx('©xyz', [0, 18, 0x15, 0xc7, ...enc.encode(FILMED_AT)]));
  const moov = bx('moov', [...mvhd, ...trak, ...udta]);
  return new Uint8Array([...bx('ftyp', enc.encode('isom\0\0\0\0')), ...moov, ...bx('mdat', new Array(64).fill(7))]);
}

/** Whether `needle` occurs in `bytes`. */
export function contains(bytes: Uint8Array, needle: string): boolean {
  const want = enc.encode(needle);
  outer: for (let i = 0; i + want.length <= bytes.length; i += 1) {
    for (let j = 0; j < want.length; j += 1) if (bytes[i + j] !== want[j]) continue outer;
    return true;
  }
  return false;
}
