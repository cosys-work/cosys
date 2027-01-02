import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateSigningKey, randomBytes } from '@cosys/crypto';
import { memoryEngine, PenLog } from '@cosys/penlog';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import * as forDrizzle from '../src/drizzle.ts';
import * as inq from '../src/index.ts';
import * as node from '../src/node.ts';
import * as forPrisma from '../src/prisma.ts';

const { InQ, InQError, kind, records, signerOf } = inq;

describe('what InQ 1 promises', () => {
  // A name may be added in a minor version. One that goes or is renamed needs InQ 2.0.0.
  it('is these names and no others', () => {
    expect(Object.keys(inq).sort()).toEqual(
      [
        ...['InQ', 'InQError', 'NOT_YET', 'Sql'],
        ...['agentTools', 'buckets', 'changedKinds', 'containing', 'copyStore', 'couchRemote'],
        ...['csvOf', 'describedKinds', 'encrypted', 'encryptedEngine', 'encryptedVault'],
        ...['engineSql', 'exported', 'flatFrontier', 'heads', 'kind', 'kindsOf', 'kvEngine'],
        ...['latest', 'means', 'memoryEngine', 'memoryRemote', 'memoryVault', 'nearest'],
        ...['pgEngine', 'points', 'records', 's3Remote', 'signerOf', 'sqlEngine', 'sqlVault'],
        ...['vaultSql', 'versions', 'within'],
        ...['changeOf', 'couchKeeper', 'devicesOf', 'Groups', 'inEpoch', 'Mailbox', 'MEMBERSHIP'],
        ...['memoryKeeper', 's3Keeper', 'reportOf', 'STOLEN', 'STOLEN_KEY', 'StolenKeys'],
        ...['parts', 'versioned'],
        ...['Backup', 'BACKUP_DAYS', 'ErasureReceipt', 'receiptOf', 'ANSWERS', 'ERASED'],
        ...['ERASURE_RECEIPT', 'REMAINS', 'WHOLE_OF', 'WHOLE_VERSION'],
        ...['diffOf', 'diffRecords', 'isDiff', 'withDiff', 'withDiffs'],
        ...['changedLeaves', 'frame', 'stacked'],
        ...['tablesOf', 'VersionedTables', 'versionedReads'],
        ...['COUNTED', 'levelOf', 'levels', 'MAX_MIN', 'MIN_SUM', 'readAs', 'SETS', 'SUM_PRODUCT'],
        ...['trusting', 'paths', 'REACHED', 'ROUTE', 'SHORTEST', 'TOTAL', 'WHY', 'WIDEST'],
      ].sort(),
    );
    expect(Object.keys(node)).toEqual(['folderKeeper', 'openFolder']);
    expect(Object.keys(forDrizzle)).toEqual(['drizzleWith']);
    expect(Object.keys(forPrisma).sort()).toEqual(['prismaViews', 'prismaWith']);
  });
});

it('has every name in its reference', () => {
  const text = readFileSync(new URL('../tutorial/reference.md', import.meta.url), 'utf8');
  const said = new Set([...text.matchAll(/`([A-Za-z0-9_]+)[(`]/g)].map((m) => m[1]));
  const names = [inq, node, forDrizzle, forPrisma].flatMap((m) => Object.keys(m));
  expect(names.filter((name) => !said.has(name))).toEqual([]);
});

describe('an InQ and a PenLog are one format', () => {
  const rec = { id: 'a', concept: 'note@1', author: 'ana', stamp: 1, entity: 'n', refs: [] };

  it('opens what the other wrote, both ways', async () => {
    const engine = memoryEngine();
    const ours = await InQ.open({ engine, door: () => null });
    await ours.append([{ ...rec, body: { text: 'one' } }]);
    const theirs = await PenLog.open({ engine, door: () => null });
    await theirs.append([{ ...rec, id: 'b', stamp: 2, body: { text: 'two' } }]);
    const again = await InQ.open({ engine, door: () => null });
    expect((await again.scan({})).map((r) => r.id).sort()).toEqual(['a', 'b']);
  });

  it('throws an error that can be caught by InQ’s own name', async () => {
    const log = await InQ.open({ engine: memoryEngine(), door: () => null });
    await log.append([{ ...rec, body: 1 }]);
    await expect(log.append([{ ...rec, body: 2 }])).rejects.toBeInstanceOf(InQError);
  });
});

describe('a folder', () => {
  const Note = kind('note@1', {
    body: z.object({ text: z.string() }),
    samples: [{ text: 'a' }, { text: 1 }],
  });

  it('keeps both versions after a restart, and refuses another key', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'inq-'));
    try {
      const o = { key: randomBytes(32), kinds: [Note], signer: signerOf(generateSigningKey()) };
      const first = await node.openFolder(folder, o);
      await records(first, Note).add({ entity: 'n', stamp: 1, body: { text: 'one' } });
      await records(first, Note).replace({ entity: 'n', stamp: 2, body: { text: 'two' } });
      first.close();
      const second = await node.openFolder(folder, o);
      const notes = records(second, Note);
      expect((await notes.latest('n')).value?.body.text).toBe('two');
      expect((await notes.history('n')).value).toHaveLength(2);
      second.close();
      await expect(node.openFolder(folder, { ...o, key: randomBytes(32) })).rejects.toThrow();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('two programs on one folder', () => {
  const Note = kind('note@1', {
    body: z.object({ text: z.string() }),
    samples: [{ text: 'a' }, { text: 1 }],
  });
  const folder = mkdtempSync(join(tmpdir(), 'inq-two-'));
  const o = { key: randomBytes(32), kinds: [Note], signer: signerOf(generateSigningKey()) };
  afterAll(() => rmSync(folder, { recursive: true }));

  it('each read what the other wrote, and neither what the other forgot', async () => {
    const [a, b] = [await node.openFolder(folder, o), await node.openFolder(folder, o)];
    try {
      const [one, two] = [records(a, Note), records(b, Note)];
      const kept = await one.add({ entity: 'n', stamp: 1, body: { text: 'from a' } });
      await two.add({ entity: 'm', stamp: 2, body: { text: 'from b' } });
      expect((await two.latest('n')).value?.body.text).toBe('from a');
      expect((await one.latest('m')).value?.body.text).toBe('from b');
      await a.redact([kept], { stamp: 3 });
      expect((await two.latest('n')).value).toBeNull();
      expect((await b.explain(kept)).state).toBe('redacted');
    } finally {
      a.close();
      b.close();
    }
  });
});

describe('a person with several devices', () => {
  const key = (n: number) => new Uint8Array(32).fill(n);
  const paper = signerOf(key(9)); // the recovery key, on no device

  async function device(n: number) {
    const groups = new inq.Groups((_, by) => by === paper.author);
    const stolen = new inq.StolenKeys((r) => groups.mayManage(r));
    const signer = signerOf(key(n));
    const log = await InQ.open({
      engine: memoryEngine(),
      vault: inq.memoryVault(),
      signer: n === 9 ? paper : signer,
      door: (r) => groups.mayWrite(r),
      content: (_, x) => x,
      stolen,
    });
    const note = (stamp: number, group: string, text: string) =>
      log.append([
        {
          concept: 'note@1',
          entity: 'n',
          stamp,
          body: text,
          refs: inq.inEpoch(groups.now(group) as inq.Epoch),
        },
      ]);
    const box = (keeper: inq.Keeper, group: string) =>
      new inq.Mailbox(keeper, { secret: key(n), members: inq.devicesOf(groups, group, stolen) });
    const texts = async () =>
      (await log.scan({ concepts: ['note@1'] })).filter((r) => r.entity !== '').map((r) => r.body);
    return { log, groups, signer, note, box, texts };
  }

  it('shuts out a lost one, which reads nothing newer', async () => {
    const [desk, phone, tablet] = [await device(1), await device(2), await device(3)];
    const office = await device(9);
    const change = { concept: inq.MEMBERSHIP, entity: 'us', stamp: 1, body: {} };
    const all = { adds: [desk, phone, tablet].map((d) => d.signer.author) };
    const [us = ''] = await office.log.append([{ ...change, refs: inq.changeOf(null, all) }]);
    const roll = inq.memoryRemote();
    const keeper = inq.memoryKeeper();
    await office.log.push(roll);
    for (const d of [desk, phone, tablet]) await d.log.pull(roll);

    await desk.note(2, us, 'before');
    await desk.log.sync(desk.box(keeper, us));
    for (const d of [phone, tablet]) {
      await d.log.sync(d.box(keeper, us));
      expect(await d.texts()).toEqual(['before']);
    }

    const now = office.groups.now(us) as inq.Epoch;
    const out = { removes: [phone.signer.author] };
    await office.log.append([{ ...change, stamp: 3, refs: inq.changeOf(now, out) }]);
    await office.log.push(roll);
    for (const d of [desk, tablet]) await d.log.pull(roll);
    await desk.note(4, us, 'after');
    await desk.log.sync(desk.box(keeper, us));
    await phone.log.sync(phone.box(keeper, us)); // it was not told yet, and still cannot read it
    expect(await phone.texts()).toEqual(['before']);
    await tablet.log.sync(tablet.box(keeper, us));
    expect((await tablet.texts()).sort()).toEqual(['after', 'before']);
    await phone.log.pull(roll);
    expect((await phone.log.sync(phone.box(keeper, us))).standing).toBe('out');
  });
});

describe('a backup and a receipt', () => {
  it('brings back what was kept and not what was erased, and says what was erased', async () => {
    const Ask = kind('ask@1', {
      body: z.object({ text: z.string() }),
      samples: [{ text: 'a' }, { text: 1 }],
    });
    const signer = signerOf(generateSigningKey());
    const open = () =>
      InQ.open({
        engine: memoryEngine(),
        vault: inq.memoryVault(),
        signer,
        door: () => null,
        ...inq.kindsOf([Ask, inq.ErasureReceipt]),
      });
    const ask = (stamp: number, text: string) =>
      Ask.draft({ entity: 'tea', stamp, body: { text } });
    const log = await open();
    const [gone = '', asks = ''] = await log.append([ask(1, 'more tea'), ask(2, 'erase it')]);
    await log.redact([gone], { stamp: 3 });
    const receipt = await inq.receiptOf(log, [gone], { stamp: 4, answers: asks, backupDays: 31 });
    expect(receipt.body).toEqual({ outcome: 'complete', backupDays: inq.BACKUP_DAYS });
    await log.append([receipt]);

    const backup = new inq.Backup(inq.memoryKeeper(), randomBytes(32));
    await log.backUp(backup, 5);
    const fresh = await open();
    await fresh.restore(backup);
    expect((await fresh.explain(asks)).state).toBe('open');
    expect((await fresh.explain(gone)).state).toBe('redacted');
  });
});

describe('what the records of one thing come to', () => {
  const open = (kinds: Parameters<typeof inq.kindsOf>[0]) =>
    InQ.open({
      engine: memoryEngine(),
      vault: inq.memoryVault(),
      signer: signerOf(generateSigningKey()),
      door: () => null,
      ...inq.kindsOf(kinds),
    });

  it('is merged part by part, in any order, and takes in what comes later', async () => {
    const Lot = kind('lot@1', {
      body: z.object({ price: z.number(), sold: z.boolean(), checked: z.boolean() }),
      samples: [{ price: 1, sold: false, checked: true }],
      archetype: inq.parts({ price: 'least', sold: 'any', checked: 'every' }),
    });
    const bodies = [
      { price: 40, sold: false, checked: true },
      { price: 35, sold: true, checked: true },
      { price: 38, sold: false, checked: false },
    ];
    for (const order of [bodies, [...bodies].reverse()]) {
      const lots = records(await open([Lot]), Lot);
      for (const [i, body] of order.entries()) {
        await lots.add({ entity: 'a', stamp: i + 1, body });
        if (i === 0) expect((await lots.value('a')).value).toEqual(body);
      }
      expect((await lots.value('a')).value).toEqual({ price: 35, sold: true, checked: false });
    }
  });

  it('is the body of the highest rank, whole', async () => {
    const Say = kind('say@1', {
      body: z.object({ rank: z.int(), text: z.string() }),
      samples: [{ rank: 1, text: 'a' }],
      archetype: 'ranked',
    });
    const says = records(await open([Say]), Say);
    await says.add({ entity: 'a', stamp: 1, body: { rank: 2, text: 'doctor' } });
    await says.add({ entity: 'a', stamp: 2, body: { rank: 1, text: 'guest' } });
    expect((await says.value('a')).value).toEqual({ rank: 2, text: 'doctor' });
  });
});

describe('why an answer holds', () => {
  it('reads links through a semiring', async () => {
    const log = await InQ.open({ engine: memoryEngine(), door: () => null });
    const road = (id: string, a: string, b: string, km: number) => ({
      ...{ id, concept: 'road@1', author: 'ana', stamp: 1, entity: id, body: { km } },
      refs: [
        { role: 'a', target: a },
        { role: 'b', target: b },
      ],
    });
    await log.append([road('r1', 'x', 'y', 4), road('r2', 'y', 'z', 3), road('r3', 'x', 'z', 9)]);
    const along = { concept: 'road@1', from: '@ref.a', to: '@ref.b', weight: 'km' };
    const to = async <T>(worth: inq.Worth<T>) =>
      (await inq.paths(log, { from: 'x', along, worth })).value.get('z');
    expect(await to(inq.SHORTEST)).toBe(7);
    expect(await to(inq.WHY)).toEqual([['r3'], ['r1', 'r2']]);
  });
});
