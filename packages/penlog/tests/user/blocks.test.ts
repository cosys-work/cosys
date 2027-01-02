import { randomKey, sha256Bytes } from '@cosys/crypto';
import { mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { encrypted, memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';
import { AbsentBlock, extremes, product, slice, sums, type Dense, type Grid } from '../../src/user/arrays.ts';
import { blockCells, isBlock, putBlock, type BlockRef } from '../../src/user/blocks.ts';
import { MissingPiece, sendFile, type Pieces } from '../../src/user/files.ts';
import type { Table } from '../../src/user/table.ts';
import { brought, rowsOf, withViews } from '../../src/user/views.ts';
import { shrunk, smaller } from '../../src/user/zoom.ts';

const r = mulberry32(21);
const door = (): null => null;
const some = (shape: readonly number[], top = 200): Dense => ({
  shape,
  data: Float64Array.from({ length: shape.reduce((n, s) => n * s, 1) }, () =>
    Math.floor(r() * top),
  ),
});
type Ends = readonly (readonly [number, number])[];
/** The cells of a box, one at a time. */
const part = (x: Dense, box: Ends): number[] =>
  box
    .reduce<number[][]>(
      (all, [a, b]) => all.flatMap((at) => Array.from({ length: b - a }, (_, i) => [...at, a + i])),
      [[]],
    )
    .map((at) => x.data[at.reduce((n, p, i) => n * (x.shape[i] as number) + p, 0)] as number);
const watched = (held: Pieces): { pieces: Pieces; asked: string[] } => {
  const asked: string[] = [];
  return { asked, pieces: { ...held, get: (n) => (asked.push(n), held.get(n)) } };
};

const TILES: Grid = {
  concept: 'tile@1',
  axes: [
    { path: 'y', size: 4 },
    { path: 'x', size: 6 },
  ],
  cells: 'v',
};
const tile = (id: string, y: number, x: number, v: unknown, stamp = 1, refs: Rec['refs'] = []) => ({
  id,
  concept: 'tile@1',
  author: 'ana',
  stamp,
  entity: 'map',
  refs,
  body: { y, x, v } as Rec['body'],
});
const logOf = async (records: readonly Rec[]): Promise<Log> => {
  const log = new Log({ engine: memoryEngine(), door });
  await log.append(records);
  return log;
};

describe('where a copy is written', () => {
  it('is refused when its path names what every object has', async () => {
    const pieces = memoryRemote();
    const log = await logOf([tile('a', 0, 0, await putBlock(pieces, some([4, 6])))]);
    const [y, x] = TILES.axes as [Grid['axes'][number], Grid['axes'][number]];
    const copy = (path: string, cells = 'v') =>
      smaller(
        log,
        { ...TILES, pieces },
        {
          to: { concept: 'copy@1', axes: [{ ...y, path }, x], cells },
          by: [2, 2],
          pieces,
          entity: 'map',
          stamp: 2,
        },
      );
    for (const path of ['__proto__.odd', 'a.__proto__.odd', 'constructor.prototype.odd']) {
      await expect(copy(path)).rejects.toThrow('cannot be written');
      await expect(copy('y', path)).rejects.toThrow('cannot be written');
    }
    expect(({} as Record<string, unknown>)['odd']).toBeUndefined();
    expect((await copy('at.y'))[0]?.body).toMatchObject({ at: { y: 0 }, x: 0 });
  });
});

describe('a large block', () => {
  it('gives back any part of itself, whatever its shape, chunks and kind of number', async () => {
    const pieces = memoryRemote();
    for (const [shape, chunk] of [
      [[7], [3]],
      [
        [5, 9],
        [2, 4],
      ],
      [
        [4, 3, 5],
        [3, 3, 2],
      ],
      [[300, 400], undefined],
    ] as const)
      for (const [cells, by] of [
        ['u8', 1],
        ['i16', -100],
        ['i32', 70_000],
        ['f32', 0.25],
        ['f64', 0.1],
      ] as const) {
        const x = some(shape);
        const data = x.data.map((v) => v * by || 0);
        data[0] = 200 * by;
        const block = await putBlock(pieces, { shape, data, ...(chunk && { chunk }) });
        expect([block.cells, isBlock(block)]).toEqual([cells, true]);
        expect((await blockCells(pieces, block)).data).toEqual(data);
        for (let n = 0; n < 5; n++) {
          const box = shape.map((s) => {
            const a = Math.floor(r() * s);
            return [a, a + 1 + Math.floor(r() * (s - a))] as const;
          });
          const got = await blockCells(pieces, block, box);
          expect(got.shape).toEqual(box.map(([a, b]) => b - a));
          expect([...got.data]).toEqual(part({ shape, data }, box));
        }
      }
  });

  it('reads the pieces that a part touches, each once', async () => {
    const { pieces, asked } = watched(memoryRemote());
    // Four pieces of a mebibyte, sixteen chunks in each.
    const x = some([2048, 2048]);
    const block = await putBlock(pieces, { ...x, cells: 'u8' });
    expect([block.pieces.length, block.chunk]).toEqual([4, [256, 256]]);
    asked.length = 0;
    const box = [
      [1000, 1040],
      [250, 700],
    ] as const;
    expect([...(await blockCells(pieces, block, box)).data]).toEqual(part(x, box));
    expect(asked.sort()).toEqual([block.pieces[1], block.pieces[2]].sort());
  });

  it('refuses what it cannot keep exactly, and what is no block', async () => {
    const pieces = memoryRemote();
    const put = (o: object) => putBlock(pieces, { shape: [2], data: [1, 2], ...o });
    await expect(put({ data: [1] })).rejects.toThrow('one number for each cell');
    await expect(put({ shape: [2, 0] })).rejects.toThrow('above zero');
    await expect(put({ chunk: [1, 1] })).rejects.toThrow('above zero');
    await expect(put({ data: [1, 256], cells: 'u8' })).rejects.toThrow('exactly');
    // What is not known and what is minus nothing are kept too.
    const odd = await put({ data: [NaN, -0] });
    expect([odd.cells, ...(await blockCells(pieces, odd)).data]).toEqual(['f32', NaN, -0]);
    for (const wrong of [{ cells: 'toString' }, { shape: [3] }, { chunk: [0] }, { size: 7 }])
      expect(isBlock({ ...odd, ...wrong })).toBe(false);
    await expect(blockCells(pieces, { ...odd, shape: [9] })).rejects.toThrow('not a block');
    await expect(blockCells(pieces, odd, [[0, 3]])).rejects.toThrow('lies in the block');
  });
});

describe('an array whose blocks lie in pieces', () => {
  it('answers as one whose blocks lie in the records', async () => {
    const pieces = memoryRemote();
    const inside: Rec[] = [];
    const outside: Rec[] = [];
    for (const [y, x] of [
      [0, 0],
      [0, 6],
      [4, 0],
      [4, 6],
    ] as const) {
      const { data } = some([4, 6]);
      const id = `t${y}${x}`;
      inside.push(tile(id, y, x, [...data]));
      // One of them stays in its record, since a grid may hold both.
      const v = id === 't46' ? [...data] : await putBlock(pieces, { shape: [4, 6], data });
      outside.push(tile(id, y, x, v));
    }
    const [a, b] = [await logOf(inside), await logOf(outside)];
    const apart = { ...TILES, pieces };
    const box = [
      [1, 7],
      [3, 11],
    ] as const;
    expect(await slice(b, apart, box)).toEqual(await slice(a, TILES, box));
    expect(await sums(b, apart, box, [0])).toEqual(await sums(a, TILES, box, [0]));
    expect(await extremes(b, apart, box)).toEqual(await extremes(a, TILES, box));
    const by = (grid: Grid) => ({ grid, box });
    expect(await product(b, by(apart), by(apart), [[0, 0]])).toEqual(
      await product(a, by(TILES), by(TILES), [[0, 0]]),
    );
  });

  it('names the records whose pieces are not here, and keeps what it fetched', async () => {
    const [far, here] = [encrypted(memoryRemote(), randomKey()), memoryRemote()];
    const whole = some([4, 6]);
    const v = await putBlock(here, whole);
    await sendFile(here, far, v);
    const log = await logOf([tile('near', 0, 0, [...whole.data]), tile('far', 0, 6, v)]);
    const mine = memoryRemote();
    const box = [
      [0, 4],
      [0, 12],
    ] as const;
    for (const grid of [TILES, { ...TILES, pieces: mine }]) {
      const { value } = await slice(log, grid, box);
      expect([value.absent, value.missing]).toEqual([['far'], 24]);
      expect((await sums(log, grid, box, [1])).value.absent).toEqual(['far']);
      await expect(extremes(log, grid, box)).rejects.toThrow(AbsentBlock);
    }
    // A block outside the box is not asked for.
    expect((await slice(log, TILES, [box[0], [0, 6]])).value.absent).toEqual([]);
    const both = { ...TILES, pieces: [mine, far], keep: true };
    expect((await slice(log, both, box)).value).toMatchObject({ absent: [], missing: 0 });
    expect((await slice(log, { ...TILES, pieces: mine }, box)).value.absent).toEqual([]);
    // A place that is out of reach is another matter than one without the piece.
    const away: Pieces = { ...mine, get: () => Promise.reject(new Error('no network')) };
    await expect(slice(log, { ...TILES, pieces: away }, box)).rejects.toThrow('no network');
  });

  it('passes over cells that are not known, and blocks of another shape', async () => {
    const pieces = memoryRemote();
    const data = Array.from({ length: 24 }, (_, i) => (i === 5 ? NaN : i));
    const log = await logOf([
      tile('a', 0, 0, await putBlock(pieces, { shape: [4, 6], data })),
      tile('b', 0, 0, await putBlock(pieces, { shape: [6, 4], data })),
    ]);
    const box = [
      [0, 1],
      [0, 6],
    ] as const;
    const { value } = await slice(log, { ...TILES, pieces }, box);
    expect([...value.data, value.missing]).toEqual([0, 1, 2, 3, 4, NaN, 1]);
    // Another record that knows the cell fills it, and disputes nothing.
    const row = Array.from({ length: 24 }, (_, i) => (i < 6 ? i : NaN));
    await log.append([tile('c', 0, 0, await putBlock(pieces, { shape: [4, 6], data: row }))]);
    const more = (await slice(log, { ...TILES, pieces }, box)).value;
    expect([more.missing, more.contested, more.data[5]]).toEqual([0, [], 5]);
  });

  it('gives a view its cells, and says so when it cannot', async () => {
    const CELLS: Table = {
      concept: 'tile@1',
      each: { kind: 'cells', cells: 'v', axes: TILES.axes },
      columns: { y: { path: '@at.y', type: 'int' }, v: { path: '@value', type: 'real' } },
    };
    const pieces = memoryRemote();
    const data = Array.from({ length: 24 }, (_, i) => (i === 5 ? NaN : i));
    const v = await putBlock(pieces, { shape: [4, 6], data });
    const other = await putBlock(pieces, { shape: [6, 4], data });
    const held = async () =>
      logOf([
        tile('a', 0, 0, v),
        tile(
          'b',
          4,
          0,
          data.map((x) => x || 0),
        ),
        tile('c', 0, 6, other),
      ]);
    const rows = async (from?: Pieces) => {
      const parts = await (await held()).parts(['tile@1']);
      if (from) await brought(parts, CELLS.each, from);
      return parts.flatMap((p) => rowsOf(p, Object.values(CELLS.columns), CELLS.each));
    };
    const got = await rows(pieces);
    expect(got).toHaveLength(23 + 24);
    expect(got.slice(3, 7)).toEqual([
      [0, 3],
      [0, 4],
      [1, 6],
      [1, 7],
    ]);
    await expect(rows()).rejects.toThrow('nothing says where');
    await expect(rows(memoryRemote())).rejects.toThrow(MissingPiece);
    const scan = async (from?: Pieces) =>
      withViews(await held(), { 'cell@1': CELLS }, from).scan({ concepts: ['cell@1'] });
    expect(await scan(pieces)).toHaveLength(47);
    await expect(scan()).rejects.toThrow(MissingPiece);
  });
});

describe('smaller copies', () => {
  it('stand for the cells that are known', () => {
    const x: Dense = {
      shape: [3, 4],
      data: Float64Array.from([1, 2, 3, NaN, 4, 5, 6, NaN, 7, NaN, NaN, NaN]),
    };
    expect(shrunk(x, [2, 2])).toEqual({ shape: [2, 2], data: Float64Array.of(3, 4.5, 7, NaN) });
    const as = (how: 'least' | 'greatest' | 'first') => [...shrunk(x, [2, 2], how).data];
    expect(as('least')).toEqual([1, 3, 7, NaN]);
    expect(as('greatest')).toEqual([5, 6, 7, NaN]);
    expect(as('first')).toEqual([1, 3, 7, NaN]);
    expect(() => shrunk(x, [2])).toThrow('each axis');
    expect(() => shrunk(x, [0, 2])).toThrow('each axis');
  });

  it('are made once, again when the original changes, and go when it is redacted', async () => {
    const engine = memoryEngine();
    const signer = signerOf(sha256Bytes(new TextEncoder().encode('ana')));
    const vault = memoryVault();
    const log = await SealedLog.open({ content: anything, engine, vault, signer, door });
    const pieces = memoryRemote();
    const from = { ...TILES, pieces };
    const to: Grid = {
      concept: 'half@1',
      axes: [
        { path: 'at.y', size: 4 },
        { path: 'at.x', size: 6 },
      ],
      cells: 'v',
      pieces,
      current: true,
    };
    const whole = some([8, 18]);
    const add = async (y: number, x: number, data: number[], refs: Rec['refs'] = []) => {
      const {
        id: _,
        author: __,
        ...rest
      } = tile('', y, x, await putBlock(pieces, { shape: [4, 6], data }), 1, refs);
      return ((await log.append([rest])) as [string])[0];
    };
    const ids: string[] = [];
    for (const y of [0, 4])
      for (const x of [0, 6, 12])
        ids.push(
          await add(
            y,
            x,
            part(whole, [
              [y, y + 4],
              [x, x + 6],
            ]),
          ),
        );
    const ask = (stamp: number) =>
      smaller(log, from, { to, by: [2, 2], pieces, entity: 'map', stamp });
    const first = await ask(2);
    // The third column of tiles begins a second block of the copy.
    expect(first.map((x) => x.refs.length)).toEqual([4, 2]);
    expect(first.every((x) => isBlock((x.body as { v: BlockRef }).v))).toBe(true);
    await log.append(first);
    expect(await ask(3)).toEqual([]);
    const box = [
      [0, 4],
      [0, 9],
    ] as const;
    expect((await slice(log, to, box)).value.data).toEqual(shrunk(whole, [2, 2]).data);

    // A tile that takes the place of another makes one block again.
    whole.data.fill(9, 0, 6);
    const again = part(whole, [
      [0, 4],
      [0, 6],
    ]);
    for (const stamp of [4, 5]) {
      ids[0] = await add(0, 0, again, [{ role: 'supersedes', target: ids[0] as string }]);
      const second = await ask(stamp);
      // Only the copy that stands is replaced, and not those before it.
      expect(second.map((x) => x.refs.map((y) => y.role))).toEqual([
        ['made-from', 'made-from', 'made-from', 'made-from', 'supersedes'],
      ]);
      await log.append(second);
      expect(await ask(stamp)).toEqual([]);
    }
    expect((await slice(log, to, box)).value.data).toEqual(shrunk(whole, [2, 2]).data);

    await log.redact([ids[2] as string], { stamp: 6 });
    const { missing } = (await slice(log, to, box)).value;
    expect(missing).toBe(4 * 3);
    // The copy can be made of what is left.
    await log.append(await ask(7));
    expect((await slice(log, to, box)).value.missing).toBe(2 * 3);

    await expect(
      smaller(log, TILES, {
        to: { ...to, concept: 'x@1' },
        by: [2, 2],
        pieces,
        entity: 'm',
        stamp: 8,
      }),
    ).rejects.toThrow(AbsentBlock);
  });
});
