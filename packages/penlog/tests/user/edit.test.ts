import { sha256Bytes } from '@cosys/crypto';
import { gen, mulberry32, PenError, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { edited } from '../../src/user/edit.ts';
import { frontierIn } from '../../src/user/frontier.ts';
import type { Cell, Table } from '../../src/user/table.ts';
import { rowsOf } from '../../src/user/views.ts';
import { anything } from '../../src/testing.ts';

const table: Table = {
  concept: 'reading@1',
  frontier: 'head',
  columns: {
    id: { path: '@id', type: 'text' },
    n: { path: 'n', type: 'int' },
    yes: { path: 'a.yes', type: 'bool' },
    x: { path: 'a.x', type: 'text' },
  },
};
const door = (): null => null;
const rec = (id: string, body: unknown, refs: Rec['refs'] = [], entity = 'p'): Rec => ({
  id,
  concept: 'reading@1',
  author: 'ana',
  stamp: 1,
  entity,
  refs,
  body: body as Rec['body'],
});
const logOf = async (...records: Rec[]): Promise<Log> => {
  const log = new Log({ engine: memoryEngine(), door });
  await log.append(records);
  return log;
};
const rowsIn = async (log: Log): Promise<Record<string, Cell>[]> => {
  const all = await log.parts(['reading@1']);
  const names = Object.keys(table.columns);
  return frontierIn(all, all, 'head')
    .parts.flatMap((p) => rowsOf(p, Object.values(table.columns)))
    .map((cells) => Object.fromEntries(cells.map((c, i) => [names[i], c])));
};

describe('a change to a row', () => {
  it('keeps the laws of a lens, and all that the table does not show', async () => {
    const r = mulberry32(3);
    const draw = (): Record<string, Cell> =>
      Object.fromEntries(
        Object.entries({
          n: gen.pick([null, 0, 4, 5])(r),
          yes: gen.pick([null, true, false])(r),
          x: gen.pick([null, 'low', '7'])(r),
        }).filter(() => r() < 0.6),
      );
    let written = 0;
    for (let run = 0; run < 200; run++) {
      const a = {
        ...(r() < 0.7 && { yes: r() < 0.5 }),
        ...(r() < 0.7 && { x: 'high' }),
        kept: run,
      };
      const log = await logOf(
        rec('r0', { ...(r() < 0.7 && { n: 1 }), ...(r() < 0.8 && { a }), more: [run, null] }, [
          { role: 'about', target: 'other' },
        ]),
      );
      const put = async (at: string, id: string, set: Record<string, Cell>): Promise<string> => {
        const draft = await edited(log, table, { id: at, set, stamp: 2 });
        if (!draft) return at;
        written++;
        await log.append([{ ...draft, id, author: 'bina' }]);
        return id;
      };
      const [before] = await rowsIn(log);
      expect(await edited(log, table, { id: 'r0', set: before ?? {}, stamp: 2 })).toBe(null);
      const [first, second] = [draw(), draw()];
      const one = await put('r0', 'r1', first);
      expect(await rowsIn(log)).toEqual([{ ...before, ...first, id: one }]);
      const two = await put(one, 'r2', second);
      expect(await rowsIn(log)).toEqual([{ ...before, ...first, ...second, id: two }]);
      const [last] = await log.scan({ ids: [two] });
      const body = last?.body as { more: unknown; a?: { kept?: number } };
      expect(body.more).toEqual([run, null]);
      expect(last?.refs).toContainEqual({ role: 'about', target: 'other' });
      const [old] = await log.scan({ ids: ['r0'] });
      expect(body.a?.kept).toBe((old?.body as typeof body).a?.kept);
    }
    expect(written).toBeGreaterThan(200);
  });

  it('writes JSON back as what it was, and nothing that would be lost or read otherwise', async () => {
    const log = await logOf(rec('r0', { n: 0.5, a: { x: [1, 2] } }), rec('r1', { n: 1, a: 3 }));
    const set = (id: string, values: Record<string, Cell>, of = table) =>
      edited(log, of, { id, set: values, stamp: 2 });
    expect((await set('r0', { x: '[3]' }))?.body).toEqual({ n: 0.5, a: { x: [3] } });
    for (const [id, values, why] of [
      ['r0', { x: '[3, 4]' }, 'would read'],
      ['r0', { x: 'three' }, 'not like it'],
      ['r0', { x: '{}' }, 'not like it'],
      ['r0', { n: 3 }, 'does not show'],
      ['r1', { n: 1.5 }, 'would read'],
      ['r1', { yes: true }, 'no place'],
      ['r1', { id: 'r9' }, "not in the record's body"],
      ['r1', { constructor: 'x' }, 'no column'],
      ['none', { n: 1 }, 'not in this table'],
    ] as const)
      await expect(set(id, values), why).rejects.toThrow(why);
    const both = { ...table, columns: { n: table.columns['n'], m: table.columns['n'] } } as Table;
    await expect(set('r1', { n: 2 }, both)).rejects.toThrow('m would read 2');
    const odd = { ...table, columns: { p: { path: '__proto__.q', type: 'int' } } } as Table;
    const made = await set('r1', { p: 1 }, odd);
    expect(JSON.stringify(made?.body)).toBe('{"a":3,"n":1,"__proto__":{"q":1}}');
    expect(({} as { q?: number }).q).toBe(undefined);
  });

  it('is refused over a later version, and settles between versions side by side', async () => {
    const over = (id: string): Rec['refs'] => [{ role: 'supersedes', target: id }];
    const log = await logOf(
      rec('r0', { n: 0 }),
      rec('r1', { n: 1 }, over('r0')),
      rec('r2', { n: 2 }, over('r0')),
      rec('q', { n: 1 }, [], 'someone else'),
    );
    await expect(edited(log, table, { id: 'r0', set: { n: 5 }, stamp: 2 })).rejects.toThrow(
      /a later version is held: r[12]/,
    );
    await expect(edited(log, table, { id: 'r1', also: ['q'], set: {}, stamp: 2 })).rejects.toThrow(
      PenError,
    );
    const chosen = await edited(log, table, { id: 'r1', also: ['r2'], set: {}, stamp: 2 });
    expect(chosen).toMatchObject({ body: { n: 1 }, refs: [...over('r1'), ...over('r2')] });
  });

  it('goes into a sealed log as it is, and not over a redacted record', async () => {
    const signer = signerOf(sha256Bytes(new TextEncoder().encode('ana')));
    const log = await SealedLog.open({
      content: anything,
      engine: memoryEngine(),
      vault: memoryVault(),
      signer,
      door,
    });
    const { id: _, author: __, ...first } = rec('', { n: 1, hidden: 'x' });
    const [id] = (await log.append([first])) as [string];
    const draft = await edited(log, table, { id, set: { n: 2 }, stamp: 2 });
    const [next] = (await log.append(draft ? [draft] : [])) as [string];
    expect(await log.scan({ ids: [next] })).toMatchObject([{ body: { n: 2, hidden: 'x' } }]);
    await log.redact([next], { stamp: 3 });
    await expect(edited(log, table, { id: next, set: { n: 3 }, stamp: 4 })).rejects.toThrow(
      'cannot be read',
    );
  });
});
