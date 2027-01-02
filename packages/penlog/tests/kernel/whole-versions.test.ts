import { readFileSync, writeFileSync } from 'node:fs';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { withDiffs } from '../../src/user/diff-records.ts';
import { newestOf } from '../../src/user/newest.ts';
import { diffOf } from '../../src/kernel/diff.ts';
import { memoryEngine } from '../../src/kernel/engine.ts';
import { kind, kindsOf } from '../../src/kernel/kinds.ts';
import { MADE_FROM, SUPERSEDES } from '../../src/kernel/log.ts';
import { memoryRemote, type Remote } from '../../src/kernel/remote.ts';
import { SealedLog, type SealedLogOptions } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { WHOLE_VERSION, WHOLE_OF } from '../../src/kernel/wholes.ts';

type Draft = Parameters<SealedLog['append']>[0][number];
const Plate = withDiffs(
  kind('plate@1', {
    body: z.object({ cells: z.array(z.number()) }),
    samples: [{ cells: [1] }, {}],
  }),
);
const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const [ana, bo, cy, out] = [signer(1), signer(2), signer(3), signer(9)];
const DESK = 'desk';
const atDesk = (who: string, owner: string): boolean =>
  who === owner || (owner === DESK && [ana, bo, cy].some((x) => x.author === who));
const open = (as: typeof ana, more: Partial<SealedLogOptions> = {}) =>
  SealedLog.open({
    ...{ ...kindsOf([Plate]), engine: memoryEngine(), vault: memoryVault() },
    ...{ signer: as, door: () => null, member: atDesk, ...more },
  });

/** The body of each version: the first has 40 numbers, and each after it changes one. */
const body = (...at: number[]) => ({
  cells: Array.from({ length: 40 }, (_, i) => (at.includes(i) ? -1 : i)),
});
const change = (base: string, stamp: number, from: object, to: object): Draft => ({
  ...{ concept: 'plate@1', entity: 'p', stamp, body: diffOf(from, to) as Draft['body'] },
  refs: [{ role: SUPERSEDES, target: base }],
});
async function one(log: SealedLog, draft: Draft): Promise<string> {
  return (await log.append([draft]))[0] as string;
}
const first = (log: SealedLog): Promise<string> =>
  one(log, { concept: 'plate@1', entity: 'p', stamp: 1, refs: [], body: body() });
/** Three versions, each of the one before. */
async function three(log: SealedLog): Promise<[string, string, string]> {
  const a = await first(log);
  const b = await one(log, change(a, 2, body(), body(3)));
  return [a, b, await one(log, change(b, 3, body(3), body(3, 7)))];
}
/** What each of these reads as: its body, or `null` when it is closed. */
async function read(log: SealedLog, ids: readonly string[]): Promise<unknown[]> {
  const held = new Map((await log.scan({ ids })).map((r) => [r.id, r]));
  return ids.map((id) => (held.get(id)?.entity === 'p' ? held.get(id)?.body : null));
}
async function bring(from: SealedLog, to: SealedLog, by: Remote = memoryRemote()): Promise<void> {
  await from.push(by);
  await to.pull(by);
}

describe('versions that hold what changed since one that is erased', () => {
  it('are read on every device that has the key of what one read as', async () => {
    const [here, there] = [await open(ana), await open(bo)];
    const ids = await three(here);
    await bring(here, there);
    await there.accept(await here.keys(ids));
    const newest = newestOf(there);
    expect((await newest.of('plate@1', 'p')).value.map((r) => r.id)).toEqual([ids[2]]);

    const { kept, moved, left } = await here.redact([ids[0]], { stamp: 9 });
    expect([kept.length, moved, left]).toEqual([1, [ids[0]], []]);
    expect(await read(here, ids)).toEqual([null, body(3), body(3, 7)]);
    await bring(here, there);
    expect(await read(there, ids)).toEqual([null, null, null]);
    expect(await there.explain(ids[2])).toMatchObject({ state: 'redacted', base: ids[0] });
    let told = 0;
    there.onLost(() => told++);
    await there.accept(await here.keys(kept));
    expect(told).toBeGreaterThan(0);
    expect(await read(there, ids)).toEqual([null, body(3), body(3, 7)]);
    expect((await newest.of('plate@1', 'p')).value.map((r) => r.body)).toEqual([body(3, 7)]);
    // The first is gone from here too, and the second and what it read as are one thing to erase.
    const again = await here.redact([ids[1]], { stamp: 10 });
    expect([...again.moved].sort()).toEqual([ids[1], ...kept].sort());
    await bring(here, there);
    await there.accept(await here.keys(again.kept));
    expect(await read(there, ids)).toEqual([null, null, body(3, 7)]);
    expect((await there.keys([...ids, ...kept])).size).toBe(1);
  });

  it('are read after another device of the group erased it, and belong to the group', async () => {
    const [here, there, third] = [await open(ana), await open(bo), await open(cy)];
    const ids = await three(here);
    await here.move(ids, { stamp: 4, to: DESK });
    await bring(here, there);
    await there.accept(await here.keys(ids));
    const { kept } = await there.redact([ids[0]], { stamp: 5 });
    expect(kept).toHaveLength(1);
    await bring(there, here);
    await here.accept(await there.keys(kept));
    expect(await read(here, ids)).toEqual([null, body(3), body(3, 7)]);
    // Whoever may erase the version may erase what it read as, whoever wrote that.
    await bring(here, third);
    await third.accept(await here.keys([...ids, ...kept]));
    const gone = await third.redact([ids[1]], { stamp: 6 });
    expect([[...gone.moved].sort(), gone.left]).toEqual([[ids[1], ...kept].sort(), []]);
    expect(await read(third, ids)).toEqual([null, null, body(3, 7)]);
  });

  it('are kept by the device that wrote them while it had not heard', async () => {
    const d = { engine: memoryEngine(), vault: memoryVault() };
    const [here, there] = [await open(ana), await open(bo, d)];
    const a = await first(here);
    await here.move([a], { stamp: 2, to: DESK });
    await bring(here, there);
    await there.accept(await here.keys([a]));
    const b = await one(there, change(a, 3, body(), body(5)));
    expect((await here.redact([a], { stamp: 4 })).kept).toEqual([]);
    await bring(here, there);
    expect(await read(there, [a, b])).toEqual([null, body(5)]);
    const held = () => there.scan({ concepts: [WHOLE_VERSION], targets: [b] });
    expect(await held()).toHaveLength(1);
    await bring(here, there);
    await there.verify();
    expect(await held()).toHaveLength(1);
    expect(await read(await open(bo, d), [a, b])).toEqual([null, body(5)]);
    // And so does everyone it gives the keys to.
    await bring(there, here);
    await here.accept(await there.keys([b, ...(await held()).map((r) => r.id)]));
    expect(await read(here, [a, b])).toEqual([null, body(5)]);
  });

  it('are kept by the next start when the last was cut short', async () => {
    const d = { engine: memoryEngine(), vault: memoryVault() };
    const [here, there] = [await open(ana), await open(bo, d)];
    const a = await first(here);
    await here.move([a], { stamp: 2, to: DESK });
    await bring(here, there);
    await there.accept(await here.keys([a]));
    const b = await one(there, change(a, 3, body(), body(5)));
    await here.redact([a], { stamp: 4 });
    // The erasure comes to the store, and the vault has no note of what was known.
    await (await open(cy, { engine: d.engine })).pull(here.served());
    const { setNote: _, note: __, ...vault } = d.vault;
    expect(await read(await open(bo, { ...d, vault }), [a, b])).toEqual([null, body(5)]);
  });

  it('are not what somebody else says, and only the log writes what one read as', async () => {
    const [here, there, liar] = [await open(ana), await open(bo), await open(out)];
    const ids = await three(here);
    const refs = [WHOLE_OF, MADE_FROM].map((role) => ({ role, target: ids[1] }));
    const draft = { concept: WHOLE_VERSION, entity: 'p', stamp: 2, refs, body: body(1) };
    await expect(here.append([draft])).rejects.toThrow('by the log alone');
    // A device that lets its owner write anything.
    const forge = liar as unknown as {
      sealedOf(d: readonly Draft[]): Promise<never[]>;
      write(r: readonly never[]): Promise<void>;
    };
    await forge.write(await forge.sealedOf([draft]));
    const [forged] = await liar.scan({ concepts: [WHOLE_VERSION] });
    await bring(liar, there);
    await there.accept(await liar.keys([forged?.id ?? '']));
    const none = await open(ana, {
      door: (r) => (r.concept === WHOLE_VERSION ? 'not here' : null),
    });
    const own = await three(none);
    expect((await none.redact([own[0]], { stamp: 9 })).kept).toEqual([]);
    expect(await read(none, own)).toEqual([null, null, null]);
    await bring(none, there);
    await there.accept(await none.keys(own));
    expect(await read(there, own)).toEqual([null, null, null]);
    await bring(here, there);
    await there.accept(await here.keys(ids));
    await here.redact([ids[0]], { stamp: 9 });
    await bring(here, there);
    // What it is told is by `out`, who neither wrote the version nor owns its key.
    expect(await read(there, ids)).toEqual([null, null, null]);
  });

  it('stay with whoever has them when the first is given away', async () => {
    const here = await open(ana);
    const ids = await three(here);
    const { moved, kept } = await here.move([ids[0]], { stamp: 9, to: out.author });
    expect([moved, kept.length]).toEqual([[ids[0]], 1]);
    await here.handed([ids[0]]);
    expect(await read(here, ids)).toEqual([null, body(3), body(3, 7)]);
  });

  it('come to a log that takes some concepts only', async () => {
    const here = await open(ana);
    const some = await open(bo, { interest: { concepts: ['plate@1'] } });
    const ids = await three(here);
    const { kept } = await here.redact([ids[0]], { stamp: 9 });
    await bring(here, some);
    await some.accept(await here.keys([...ids, ...kept]));
    expect(await read(some, ids)).toEqual([null, body(3), body(3, 7)]);
  });

  it('are read from copies on disk that hold nothing of what went', async () => {
    const d = { engine: memoryEngine(), vault: memoryVault(), copies: memoryEngine() };
    const here = await open(ana, d);
    const count = 300;
    const drafts = Array.from({ length: count }, (_, n) => n);
    const old = await here.append(
      drafts.map((n) => ({
        concept: 'plate@1',
        entity: `p${n}`,
        stamp: 1,
        refs: [],
        body: body(),
      })),
    );
    const next = await here.append(
      drafts.map((n) => ({
        ...change(old[n] as string, 2, body(), body(n % 40)),
        entity: `p${n}`,
      })),
    );
    while (await here.warm());
    await here.redact([old[7] as string], { stamp: 3 });
    for (const log of [here, await open(ana, d), await open(ana, { ...d, memory: 20_000 })]) {
      while (await log.warm());
      const found = await log.scan({ ids: next });
      expect(found.find((r) => r.id === next[7])?.body).toEqual(body(7));
      expect(found.filter((r) => r.entity !== '')).toHaveLength(count);
    }
  }, 30_000);
});

interface Said {
  readonly tiles: Readonly<Record<string, string>>;
  readonly keys: Readonly<Record<string, string>>;
  readonly ids: readonly string[];
  readonly reads: readonly unknown[];
}
it('are read as the vectors say, which the Rust crate is held to as well', async () => {
  const file = new URL('../../vectors/whole-versions.json', import.meta.url);
  if (process.env['PENLOG_WRITE']) {
    const [here, sent] = [await open(ana), memoryRemote()];
    const ids = await three(here);
    const { kept } = await here.redact([ids[0]], { stamp: 9 });
    await here.push(sent);
    const tiles = await Promise.all(
      (await sent.list()).map(async (x) => [x, toBase64((await sent.get(x)) as Uint8Array)]),
    );
    const keys = [...(await here.keys([...ids, ...kept]))].map(([x, key]) => [x, bytesToHex(key)]);
    const said = { tiles: Object.fromEntries(tiles), keys: Object.fromEntries(keys), ids };
    writeFileSync(file, `${JSON.stringify({ ...said, reads: await read(here, ids) })}\n`);
  }
  const said = JSON.parse(readFileSync(file, 'utf8')) as Said;
  const sent = memoryRemote();
  for (const [name, bytes] of Object.entries(said.tiles)) await sent.put(name, fromBase64(bytes));
  const there = await open(bo);
  await there.pull(sent);
  await there.accept(new Map(Object.entries(said.keys).map(([x, key]) => [x, hexToBytes(key)])));
  expect(await read(there, said.ids)).toEqual(said.reads);
});
