/** Backups, and the receipt for an erasure. `crates/cosys-penlog/tests/backup.rs` reads what this wrote. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { fromBase64 } from '@cosys/crypto/base64';
import { describe, expect, it } from 'vitest';

import {
  ANSWERS,
  Backup,
  ERASED,
  ErasureReceipt,
  memoryEngine,
  memoryKeeper,
  memoryVault,
  PenLog,
  receiptOf,
  REMAINS,
  reportOf,
  signerOf,
  STOLEN_KEY,
  StolenKeys,
  type Keeper,
} from '../../src/index.ts';
import { folderKeeper } from '../../src/node.ts';

const DAY = 24 * 60 * 60 * 1000;
const key = new Uint8Array(32).fill(8);
const me = signerOf(new Uint8Array(32).fill(1));
const recovery = signerOf(new Uint8Array(32).fill(2));

async function device(signer = me) {
  const log = await PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer,
    door: () => null,
    plain: new Set([ErasureReceipt.concept]),
    content: (_, x) => x,
    stolen: new StolenKeys((r) => (r.author === recovery.author ? null : 'may not report')),
  });
  return {
    log,
    save: async (n: number, refs: { role: string; target: string }[] = []) =>
      (
        await log.append([{ concept: 'note@1', entity: `t:${n}`, stamp: n, refs, body: { n } }])
      )[0] as string,
    read: async () =>
      (await log.scan({ concepts: ['note@1'] }))
        .filter((r) => r.entity !== '')
        .map((r) => r.stamp)
        .sort((a, b) => a - b),
  };
}
const counted = (to: Keeper) => {
  const put: string[] = [];
  return {
    put,
    keeper: {
      ...to,
      put: async (name: string, bytes: Uint8Array) => {
        put.push(name);
        await to.put(name, bytes);
      },
    },
  };
};

describe('a backup', () => {
  it('gives a new device all that the log could read, and writes only what is new', async () => {
    const { keeper, put } = counted(memoryKeeper());
    const backup = new Backup(keeper, key);
    const old = await device();
    for (let n = 1; n <= 3; n++) await old.save(n);
    const first = await old.log.backUp(backup, DAY);
    expect(first).toEqual({ tiles: 3, keys: 3, dropped: 0, ended: 0 });
    put.length = 0;
    await old.save(4);
    expect((await old.log.backUp(backup, 2 * DAY)).tiles).toBe(1);
    expect(put.map((name) => name.slice(0, 2).replace(/^[0-9a-f]{2}$/, 'tile'))).toEqual([
      'tile',
      'k-',
      'g-',
    ]);
    expect(await backup.list()).toEqual([DAY, 2 * DAY]);
    expect(await backup.check()).toEqual({ at: 2 * DAY, tiles: 4, keys: 4 });

    const next = await device();
    expect(await next.log.restore(backup)).toMatchObject({ at: 2 * DAY, keys: 4 });
    expect(await next.read()).toEqual([1, 2, 3, 4]);
    const before = await device();
    await before.log.restore(backup, DAY);
    expect(await before.read()).toEqual([1, 2, 3]);
    await expect(before.log.restore(backup, 5)).rejects.toThrow('there is no backup of 5');
  });

  it('has nothing left of what was erased once 31 days are over', async () => {
    const keeper = memoryKeeper();
    const backup = new Backup(keeper, key);
    const d = await device();
    const [first] = [await d.save(1), await d.save(2)];
    await d.log.backUp(backup, DAY);
    await d.log.redact([first], { stamp: 3 });
    expect(await d.log.backUp(backup, 2 * DAY)).toMatchObject({ keys: 1, dropped: 1, ended: 0 });

    // By mistake or not, it can be got back from the older one, but not into a log that knows that it was erased.
    const other = await device();
    await other.log.restore(backup, DAY);
    expect(await other.read()).toEqual([1, 2]);
    await d.log.restore(backup, DAY);
    expect(await d.read()).toEqual([2]);

    expect(await d.log.backUp(backup, 32 * DAY)).toMatchObject({ ended: 0 });
    expect(await d.log.backUp(backup, 32 * DAY + 1)).toMatchObject({ ended: 1 });
    expect(await backup.list()).toEqual([2 * DAY, 32 * DAY, 32 * DAY + 1]);
    expect((await keeper.list()).filter((name) => name.startsWith('k-'))).toHaveLength(1);
    const late = await device();
    await late.log.restore(backup);
    expect(await late.read()).toEqual([2]);
  });

  it('is not emptied by a log that has lost its records or its keys', async () => {
    const backup = new Backup(memoryKeeper(), key);
    const d = await device();
    await d.save(1);
    await d.log.backUp(backup, DAY);
    const empty = await device();
    expect(await empty.log.backUp(backup, 100 * DAY)).toEqual({
      tiles: 0,
      keys: 1,
      dropped: 0,
      ended: 1,
    });
    await empty.log.restore(backup);
    expect(await empty.read()).toEqual([1]);
  });

  it('undoes what a thief erased, once the erasure is refused', async () => {
    const backup = new Backup(memoryKeeper(), key);
    const [d, r] = [await device(), await device(recovery)];
    const id = await d.save(1);
    await d.log.backUp(backup, DAY);
    await d.log.redact([id], { stamp: 2 });
    await d.log.backUp(backup, 2 * DAY);
    const { counts } = await d.log.signedBy(me.author);
    const refuses = counts.filter((x) => x !== id);
    const [refs = []] = reportOf(me.author, { counts: [id], refuses });
    await r.log.append([{ concept: STOLEN_KEY, entity: '', stamp: 3, refs, body: {} }]);
    await d.log.pull(r.log.served());
    expect(await d.read()).toEqual([]);
    expect((await d.log.restore(backup, DAY)).keys).toBe(1);
    expect(await d.read()).toEqual([1]);
    expect(await d.log.backUp(backup, 3 * DAY)).toMatchObject({ keys: 1, dropped: 0 });
  });

  it('keeps the one before whole when it is cut short, and packs and damage do it no harm', async () => {
    const held = memoryKeeper();
    let left = Infinity;
    const keeper: Keeper = {
      ...held,
      put: async (name, bytes) => {
        if (left-- <= 0) throw new Error('no network');
        await held.put(name, bytes);
      },
    };
    const backup = new Backup(keeper, key);
    const d = await device();
    await d.save(1);
    await d.log.backUp(backup, DAY);
    await d.save(2);
    // What was written stays, so each goes one further: to the tile, the sheet and the generation.
    for (const some of [0, 1, 1]) {
      left = some;
      await expect(d.log.backUp(backup, 2 * DAY)).rejects.toThrow('no network');
      expect(await backup.check()).toMatchObject({ at: DAY, keys: 1 });
    }
    left = Infinity;
    await d.log.backUp(backup, 2 * DAY);
    await d.log.cut('note@1');
    await d.log.backUp(backup, 3 * DAY);
    const next = await device();
    await next.log.restore(backup);
    expect(await next.read()).toEqual([1, 2]);

    const sheet = (await held.list()).filter((name) => name.startsWith('k-')).at(-1) as string;
    await held.remove(sheet);
    await held.put(sheet, new Uint8Array(80));
    await expect(backup.check()).rejects.toThrow('is damaged');
    await expect(new Backup(held, new Uint8Array(32)).check()).rejects.toThrow('another key');
    await expect(d.log.backUp(new Backup(held, new Uint8Array(32)), 4 * DAY)).rejects.toThrow(
      'another key',
    );
  });

  it('is a folder', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'penlog-'));
    try {
      const at = join(folder, 'to');
      const backup = new Backup(folderKeeper(at), key);
      expect(await backup.list()).toEqual([]);
      const d = await device();
      await d.save(1);
      await d.log.backUp(backup, DAY);
      writeFileSync(join(at, 'note.half'), 'a file that was cut short');
      await d.save(2);
      await d.log.backUp(backup, 40 * DAY);
      expect(readdirSync(at).filter((name) => name.startsWith('g-'))).toHaveLength(1);
      const next = await device();
      await next.log.restore(backup);
      expect(await next.read()).toEqual([1, 2]);
      await expect(folderKeeper(at).get('../x')).rejects.toThrow('no name');
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe('a receipt for an erasure', () => {
  const targets = (refs: readonly { role: string; target: string }[], role: string) =>
    refs.filter((x) => x.role === role).map((x) => x.target);

  it('says what is gone and what remains, as the log has it', async () => {
    const d = await device();
    const [one, two] = [await d.save(1), await d.save(2)];
    const made = await d.save(3, [{ role: 'made-from', target: one }]);
    const ask = { stamp: 9, answers: 'request' };
    await expect(receiptOf(d.log, [one, two], ask)).rejects.toThrow('none of these');
    await d.log.redact([one], { stamp: 4 });
    const part = await receiptOf(d.log, [one, two], ask);
    expect(part.body).toEqual({ outcome: 'partial', backupDays: 31 });
    expect([targets(part.refs, ERASED), targets(part.refs, REMAINS)]).toEqual([[one], [two]]);
    await d.log.redact([two], { stamp: 5 });
    const whole = await receiptOf(d.log, [one, two], { ...ask, backupDays: 0 });
    expect(whole.body).toEqual({ outcome: 'complete', backupDays: 0 });
    expect(targets(whole.refs, ERASED)).toEqual([one, two].sort());
    expect(targets(whole.refs, ANSWERS)).toEqual(['request']);
    expect(await d.log.erasure([one, 'unknown'])).toEqual({ erased: [one], remains: ['unknown'] });
    expect(made).toBeTruthy();

    // Signed by the holder, and read by whoever gets it without a key.
    const [id = ''] = await d.log.append([whole]);
    const asker = await device(recovery);
    await asker.log.pull(d.log.served());
    const [read] = await asker.log.scan({ ids: [id] });
    expect(read).toMatchObject({ author: me.author, body: whole.body });
  });
});

interface Kept {
  readonly key: string;
  readonly at: number;
  readonly store: Readonly<Record<string, string>>;
  /** The name of the generation that the same log adds a millisecond later. */
  readonly next: string;
  readonly reads: readonly number[];
}
it('reads and writes the same backup as the crate', async () => {
  const kept = JSON.parse(
    readFileSync(new URL('../../vectors/backup.json', import.meta.url), 'utf8'),
  ) as Kept;
  const keeper = memoryKeeper();
  for (const [name, bytes] of Object.entries(kept.store)) await keeper.put(name, fromBase64(bytes));
  const backup = new Backup(keeper, hexToBytes(kept.key));
  const d = await device(recovery);
  await d.log.restore(backup);
  expect(await d.read()).toEqual(kept.reads);
  await d.log.backUp(backup, kept.at + 1);
  const names = (await keeper.list()).filter((name) => !(name in kept.store));
  expect(names).toEqual([kept.next]);
  expect(bytesToHex(key)).toBe(kept.key);
});
