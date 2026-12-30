import { readFileSync } from 'node:fs';

import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { mulberry32 } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
import { describe, expect, it } from 'vitest';

import { contentBytes, readContent } from '../../src/kernel/content.ts';
import { normal, plainCopy } from '../../src/kernel/tile.ts';

const vectors = JSON.parse(
  readFileSync(new URL('../../vectors/content.json', import.meta.url), 'utf8'),
) as { entity: string; body: unknown; bytes: string }[];

describe('sealed content', () => {
  // The Rust crate is held to the same file.
  it('is the bytes that the vectors say, and reads back as what was given', () => {
    expect(vectors.length).toBeGreaterThan(8);
    for (const { entity, body, bytes } of vectors) {
      expect(bytesToHex(contentBytes(entity, body))).toBe(bytes);
      expect(readContent(hexToBytes(bytes))).toEqual({ entity, body });
    }
  });

  it('gives back any JSON exactly, its lists of numbers too', () => {
    const r = mulberry32(5);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
    const kinds = [
      () => Math.floor(r() * 256),
      () => Math.floor((r() - 0.5) * 70_000),
      () => Math.floor((r() - 0.5) * 2 ** 33),
      () => Math.fround(r() - 0.5),
      () => (r() - 0.5) * 10 ** Math.floor(r() * 600 - 300),
    ];
    const value = (deep: number): unknown => {
      const what = r();
      if (what < 0.4) {
        const kind = pick(kinds);
        const list: unknown[] = Array.from({ length: Math.floor(r() * 40) }, kind);
        if (r() < 0.2) list.push(pick([null, 'x', true, [1]]));
        return list;
      }
      if (what < 0.6 || deep === 0) return pick([null, 1, -0.5, 'नमस्ते', '', true, {}, []]);
      const inside = Array.from({ length: Math.floor(r() * 4) }, () => value(deep - 1));
      return what < 0.8
        ? inside
        : Object.fromEntries(inside.map((x) => [pick(['a', 'b.c', '7', '__proto__', '@x']), x]));
    };
    for (let run = 0; run < 500; run++) {
      const text = canonicalJson(value(4));
      const bytes = contentBytes('e', JSON.parse(text));
      expect(bytes.length % 64).toBe(0);
      expect(canonicalJson(readContent(bytes).body)).toBe(text);
    }
  });

  it('copies a body as its text would, or leaves it to that', () => {
    const viaText = (body: unknown): unknown =>
      normal({ id: '', concept: '', author: '', stamp: 0, entity: '', refs: [], body }).body;
    const r = mulberry32(9);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
    const plain = [null, 1, -0, -0.5, 'नमस्ते', '\ud800', '', true, {}, []];
    const odd = [undefined, new Date(0), new Map([[1, 2]]), () => 1, { toJSON: () => 3 }, Array(2)];
    const value = (deep: number, from: readonly unknown[]): unknown => {
      if (r() < 0.4 || deep === 0) return pick(from);
      const inside = Array.from({ length: Math.floor(r() * 4) }, () => value(deep - 1, from));
      return r() < 0.5
        ? inside
        : Object.fromEntries(
            inside.map((x) => [pick(['b', 'a', '10', '9', '__proto__', '@x']), x]),
          );
    };
    let copied = 0;
    for (let run = 0; run < 2000; run++) {
      const x = value(4, run % 2 === 0 ? plain : [...plain, ...odd]);
      const copy = plainCopy(x);
      if (copy === undefined) continue;
      copied++;
      const text = viaText(x);
      expect(copy).toStrictEqual(text);
      // The keys come in the same order too.
      expect(JSON.stringify(copy)).toBe(JSON.stringify(text));
    }
    expect(copied).toBeGreaterThan(1000);
    for (const x of [...odd, NaN, Infinity, 1n, Object.create({ a: 1 })])
      expect(plainCopy(x)).toBeUndefined();
    let deep: unknown = 1;
    for (let i = 0; i < 101; i++) deep = [deep];
    expect(plainCopy(deep)).toBeUndefined();
    const given = { list: [1, { a: 1 }] };
    const copy = plainCopy(given) as typeof given;
    expect(copy.list).not.toBe(given.list);
    expect(copy.list[1]).not.toBe(given.list[1]);
  });

  it('holds a vector in about as many bytes as its numbers take', () => {
    const v = Array.from({ length: 384 }, (_, i) => Math.fround(Math.sin(i)));
    expect(contentBytes('', { v }).length).toBeLessThan(384 * 4 + 128);
  });
});
