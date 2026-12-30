import { randomKey, sha256Bytes } from '@cosys/crypto';
import { mulberry32 } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { copyStore, Log } from '../../src/kernel/log.ts';
import { encrypted, memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import {
  enginePieces,
  fileBytes,
  filesIn,
  isFile,
  MissingPiece,
  putFile,
  sendFile,
  type FileRef,
  type Pieces,
} from '../../src/user/files.ts';
import { agentTools } from '../../src/user/tools.ts';
import { anything } from '../../src/testing.ts';

const MIB = 1 << 20;
const r = mulberry32(5);
const noise = (n: number): Uint8Array => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 997) out[i] = Math.floor(r() * 256);
  return out;
};
const same = (a: Uint8Array, b: Uint8Array): boolean => Buffer.from(a).equals(Buffer.from(b));
const door = (): null => null;

describe('files', () => {
  it('gives back what was put, whole or in part, however it was handed in', async () => {
    const pieces = enginePieces(memoryEngine());
    for (const size of [0, 1, 4096, MIB - 1, MIB, MIB + 1, 2 * MIB + 5000]) {
      const bytes = noise(size);
      const file = await putFile(pieces, bytes, 'audio/ogg');
      expect(isFile(file) && file.size === size && file.type === 'audio/ogg').toBe(true);
      expect(same(await fileBytes(pieces, file), bytes)).toBe(true);
      const runs = (function* () {
        for (let i = 0; i < size; i += 700_001) yield bytes.subarray(i, i + 700_001);
      })();
      const again = await putFile(pieces, runs, 'audio/ogg');
      expect(same(await fileBytes(pieces, again), bytes)).toBe(true);
      // Each has a key of its own, so nobody can tell that two files are one.
      expect(again.pieces.some((p) => file.pieces.includes(p))).toBe(false);
      for (const [start, end] of [
        [0, 10],
        [MIB - 3, MIB + 3],
        [size - 5, size + 5],
        [7, 7],
        [size, size + 1],
      ] as const)
        expect(
          same(
            await fileBytes(pieces, file, { start, end }),
            bytes.subarray(Math.max(0, start), Math.max(0, end)),
          ),
        ).toBe(true);
    }
  });

  it('reads only the pieces that a part needs', async () => {
    const held = memoryRemote();
    const file = await putFile(held, noise(3 * MIB), 'video/mp4');
    const asked: string[] = [];
    const watched: Pieces = { ...held, get: (n) => (asked.push(n), held.get(n)) };
    await fileBytes(watched, file, { start: 2 * MIB + 1, end: 2 * MIB + 9 });
    expect(asked).toEqual([file.pieces[2]]);
  });

  it('takes a piece from the next place when one lacks it, spoils it or is out of reach', async () => {
    const mine = enginePieces(memoryEngine());
    const box = encrypted(memoryRemote(), randomKey());
    const bytes = noise(MIB + 9);
    const file = await putFile(mine, bytes, 'image/png');
    expect(await sendFile(mine, box, file)).toEqual({ sent: 2 });
    expect(await sendFile(mine, box, file)).toEqual({ sent: 0 });

    const here = enginePieces(memoryEngine());
    const spoiled: Pieces = { ...box, get: async () => new Uint8Array(9) };
    const away: Pieces = { ...box, get: () => Promise.reject(new Error('no network')) };
    await expect(fileBytes(here, file)).rejects.toThrow(MissingPiece);
    await expect(fileBytes(spoiled, file)).rejects.toThrow(MissingPiece);
    await expect(fileBytes([here, away], file)).rejects.toThrow('no network');
    const places = [here, spoiled, away, box];
    expect(same(await fileBytes(places, file, { keep: true }), bytes)).toBe(true);
    expect(same(await fileBytes(here, file), bytes)).toBe(true);
  });

  it('refuses what is no file, and one that says it is longer than it is', async () => {
    const pieces = memoryRemote();
    const file = await putFile(pieces, noise(10), 'text/plain');
    const run = (f: unknown) => fileBytes(pieces, f as FileRef);
    await expect(run({ ...file, size: 9000 })).rejects.toThrow('shorter');
    await expect(run({ ...file, size: 2 * MIB })).rejects.toThrow('not a file');
    await expect(run({ ...file, pieces: ['../x'] })).rejects.toThrow('not a file');
    const other = await putFile(pieces, noise(10), 'text/plain');
    await expect(run({ ...file, pieces: other.pieces })).rejects.toThrow('decrypted');
  });

  it('goes with its record: redacted, nobody finds its pieces or its key', async () => {
    const engine = memoryEngine();
    const signer = signerOf(sha256Bytes(new TextEncoder().encode('ana')));
    const log = await SealedLog.open({
      content: anything,
      engine,
      vault: memoryVault(),
      signer,
      door,
    });
    const pieces = enginePieces(engine);
    const file = await putFile(pieces, noise(5000), 'image/png');
    const [id] = await log.append([
      { concept: 'photo@1', stamp: 1, entity: 'e', refs: [], body: { at: [{ file }] } },
    ]);
    const files = async () =>
      (await log.scan({ concepts: ['photo@1'] })).flatMap((x) => filesIn(x.body));
    expect(await files()).toEqual([file]);
    const stored = (await engine.range('')).map(([, v]) => Buffer.from(v).toString('latin1'));
    expect(stored.some((v) => v.includes(file.fileKey) || v.includes('image/png'))).toBe(false);
    await log.redact([id as string], { stamp: 2 });
    expect(await files()).toEqual([]);
  });

  it('moves to another store with the log', async () => {
    const [from, to] = [memoryEngine(), memoryEngine()];
    const file = await putFile(enginePieces(from), noise(MIB + 1), 'image/png');
    expect(await copyStore(from, to)).toEqual({ copied: 2 });
    expect((await fileBytes(enginePieces(to), file)).length).toBe(MIB + 1);
  });

  it('shows an agent that there is a file, and not its key', async () => {
    const log = new Log({ engine: memoryEngine(), door });
    const file = await putFile(memoryRemote(), noise(10), 'image/png');
    const body = { note: 'a leaf', files: [file], file };
    await log.append([
      { id: 'p', concept: 'photo@1', author: 'a', stamp: 1, entity: 'e', refs: [], body },
    ]);
    const field = (about: string) => ({ type: 'json', about }) as const;
    const tools = agentTools({
      log,
      concepts: {
        'photo@1': {
          about: 'A photo.',
          fields: { files: field('all'), file: field('one'), 'file.fileKey': field('a slip') },
        },
      },
    });
    const { text } = await (tools.find((t) => t.name === 'find_records') as (typeof tools)[0]).call(
      { concept: 'photo@1' },
    );
    expect(text).toContain('image/png');
    expect(text).not.toContain(file.fileKey);
    expect(text).not.toContain('fileKey');
  });
});
