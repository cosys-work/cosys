import { sha256Bytes } from '@cosys/crypto';
import { gen, mulberry32 } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { among, rowsIn, type Among } from '../../src/user/answer.ts';
import { memoryEngine, type Engine } from '../../src/kernel/engine.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog, type Draft } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault, type Vault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';

const signerNamed = (name: string) => signerOf(sha256Bytes(new TextEncoder().encode(name)));
const COUNT = 300;
const draft = (n: number, batch = 0): Draft => ({
  concept: 'reading@1',
  stamp: n,
  entity: `sensor:${batch}:${n % 50}`,
  refs: [],
  body: { n, place: `Rooftop ${batch}`, tags: [`tag ${batch} ${n % 7}`] },
});
const drafts = (batch = 0): Draft[] => Array.from({ length: COUNT }, (_, n) => draft(n, batch));

interface Device {
  engine: Engine;
  vault: Vault;
  copies: Engine;
}
const device = (): Device => ({
  engine: memoryEngine(),
  vault: memoryVault(),
  copies: memoryEngine(),
});
const start = ({ engine, vault, copies }: Device, withCopies = true, name = 'ana') =>
  SealedLog.open({
    content: anything,
    engine,
    vault,
    signer: signerNamed(name),
    door: () => null,
    shapes: { 'reading@1': { n: 'int' } },
    ...(withCopies && { copies }),
  });

/** The engine, counting the tiles read from it. */
function counted(engine: Engine): Engine & { tiles: number } {
  const out = {
    ...engine,
    tiles: 0,
    read: async (keys: readonly string[]) => {
      out.tiles += keys.filter((k) => k.startsWith('t/') || k.startsWith('c/')).length;
      return engine.read(keys);
    },
  };
  return out;
}

async function answer(log: SealedLog, f: Among) {
  const parts = await among(log, 'reading@1', f);
  const ids = (which: 'redacted' | 'moved'): string[] =>
    parts.flatMap((p) => (p.closed?.[which] ?? []).map((at) => p.tile.ids[at] as string)).sort();
  return {
    rows: [...rowsIn(parts)].map(([t, at]) => JSON.stringify(t.record(at))).sort(),
    redacted: ids('redacted'),
    moved: ids('moved'),
  };
}
const ASKED: Among[] = [
  {},
  { entity: 'sensor:0:3' },
  { entity: ['sensor:1:3', 'nobody'] },
  { where: { place: 'Rooftop 1' } },
  { where: { tags: ['tag 0 2'] } },
  { where: { n: 5 }, from: 2, to: 100 },
];

describe('copies of opened tiles', () => {
  it('give what the log gives, through redactions, moves, cuts, keys and new starts', async () => {
    const r = mulberry32(3);
    for (let run = 0; run < 3; run++) {
      const d = device();
      let log = await start(d);
      const bo = signerNamed('bo').author;
      const ids = [...(await log.append(drafts(0))), ...(await log.append(drafts(1)))];
      for (let step = 0; step < 8; step++) {
        const some = [gen.pick(ids)(r), gen.pick(ids)(r)];
        const what = gen.int(0, 4)(r);
        if (what === 0) await log.redact(some, { stamp: 1000 + step }).catch(() => undefined);
        if (what === 1) await log.move(some, { stamp: 1000 + step, to: bo }).catch(() => undefined);
        if (what === 2) log = await start(d);
        if (what === 3) await log.cut('reading@1');
        if (what === 4) await log.accept(await log.handover(some));
        // A new start has nothing in memory, so it reads the copies.
        const fresh = await start(d);
        const plain = await start(d, false);
        for (const f of ASKED) {
          const right = await answer(plain, f);
          expect(await answer(log, f)).toEqual(right);
          expect(await answer(fresh, f)).toEqual(right);
        }
      }
    }
  }, 60_000);

  it('are made before anybody asks, a tile at a time', async () => {
    const d = device();
    const without = await start(d, false);
    const ids: string[] = [];
    for (let batch = 0; batch < 4; batch++) ids.push(...(await without.append(drafts(batch))));
    // One too small for a copy.
    await without.append([draft(1, 9)]);
    expect(await without.warm()).toBe(false);
    const before = await answer(without, {});

    const names = async () => (await d.copies.range('k/')).length;
    const first = await start(d);
    expect(await first.warm()).toBe(true);
    expect(await names()).toBe(1);
    // Stopped here, and gone on with after another start.
    const log = await start(d);
    let calls = 0;
    while (await log.warm()) calls++;
    expect(calls).toBe(3);
    expect(await names()).toBe(4);

    const engine = counted(d.engine);
    const copies = counted(d.copies);
    const next = await start({ ...d, engine, copies });
    engine.tiles = 0;
    expect((await answer(next, { entity: 'sensor:2:3' })).rows).toHaveLength(6);
    // The copy that holds it, and the small tile that has none.
    expect([engine.tiles, copies.tiles]).toEqual([1, 1]);
    expect(await answer(next, {})).toEqual(before);

    // A redaction takes its copy, and the next call makes one without the record.
    await next.redact([ids[5] as string], { stamp: 1 });
    expect(await next.warm()).toBe(true);
    expect(await next.warm()).toBe(false);
    const last = await start(d);
    expect(await answer(last, {})).toEqual(await answer(await start(d, false), {}));
    expect((await answer(last, {})).redacted).toEqual([ids[5]]);
  });

  it('spare a search the tiles that cannot match', async () => {
    const d = device();
    const log = await start(d);
    for (let batch = 0; batch < 4; batch++) await log.append(drafts(batch));
    await answer(log, {});
    const [engine, copies] = [counted(d.engine), counted(d.copies)];
    const next = await start({ ...d, engine, copies });
    engine.tiles = 0;
    expect((await answer(next, { where: { place: 'Rooftop 2' } })).rows).toHaveLength(COUNT);
    expect([engine.tiles, copies.tiles]).toEqual([0, 1]);
    expect((await answer(next, { entity: 'sensor:3:7' })).rows).toHaveLength(6);
    expect([engine.tiles, copies.tiles]).toEqual([0, 2]);
    expect((await answer(next, {})).rows).toHaveLength(4 * COUNT);
    expect([engine.tiles, copies.tiles]).toEqual([0, 4]);
  }, 60_000);

  it('hold nothing that can be read, and no key to a copy with a redacted record', async () => {
    const d = device();
    const keys = new Map<string, Uint8Array>();
    const vault: Vault = {
      ...d.vault,
      put: async (given) => {
        await d.vault.put(given);
        for (const [id, key] of given) keys.set(id, key);
      },
    };
    const log = await start({ ...d, vault });
    const [first = ''] = await log.append(drafts());
    await answer(log, {});
    const names = () => [...keys.keys()].filter((k) => k.startsWith('copy '));
    expect(names()).toHaveLength(1);
    expect((await d.vault.get(names())).size).toBe(1);
    const texts = (await d.copies.range('')).map(([, v]) => Buffer.from(v).toString('latin1'));
    for (const secret of ['Rooftop', 'sensor:'])
      expect(texts.some((x) => x.includes(secret))).toBe(false);

    await log.redact([first], { stamp: 1000 });
    expect((await d.vault.get(names())).size).toBe(0);
    await answer(log, {});
    const [old = '', now = ''] = names();
    expect([...(await d.vault.get([old, now])).keys()]).toEqual([now]);
    const after = await answer(await start(d), {});
    expect([after.rows.length, after.redacted]).toEqual([COUNT - 1, [first]]);
  });

  it('are closed at the next start when a redaction was cut short', async () => {
    const d = device();
    const log = await start(d);
    const [first = ''] = await log.append(drafts());
    await answer(log, {});
    // Another device's redaction arrives, and the vault fails before a key is destroyed.
    const failing = await start({
      ...d,
      vault: { ...d.vault, destroy: () => Promise.reject(new Error('no power')) },
    });
    await answer(failing, {});
    await expect(failing.redact([first], { stamp: 1000 })).rejects.toThrow('no power');
    expect((await answer(failing, {})).redacted).toEqual([first]);
    const next = await start(d);
    expect((await answer(next, {})).redacted).toEqual([first]);
    expect(await answer(await start(d), {})).toEqual(await answer(await start(d, false), {}));
  });

  it('are not left behind when a record is closed while one is being written', async () => {
    const d = device();
    const writer = await start(d, false);
    const [first = ''] = await writer.append(drafts());
    const remote = memoryRemote();
    await writer.push(remote);
    const names: string[] = [];
    let log: SealedLog;
    let once = true;
    const copies: Engine = {
      ...d.copies,
      write: async (entries) => {
        if (once && entries.some(([k]) => k.startsWith('c/'))) {
          once = false;
          await log.redact([first], { stamp: 1000 });
        }
        await d.copies.write(entries);
      },
    };
    const vault: Vault = {
      ...d.vault,
      put: async (given) => {
        names.push(...[...given.keys()].filter((k) => k.startsWith('copy ')));
        await d.vault.put(given);
      },
    };
    log = await start({ ...d, copies, vault });
    await answer(log, {});
    expect(once).toBe(false);
    const [old = ''] = names;
    expect((await d.vault.get([old])).size).toBe(0);
    expect((await answer(await start(d), {})).redacted).toEqual([first]);
  });

  it('are not taken before whoever keeps one has looked for a redaction', async () => {
    const d = device();
    const writer = await start(d, false);
    const [first = ''] = await writer.append(drafts());
    let log: SealedLog;
    let redacted = false;
    let meanwhile: Awaited<ReturnType<typeof answer>> | undefined;
    const copies: Engine = {
      ...d.copies,
      write: async (entries) => {
        const writes = (what: string) => entries.some(([k]) => k.startsWith(what));
        // Before the copy has a key, so that the redaction finds none to destroy.
        if (!redacted && writes('k/')) {
          redacted = true;
          await log.redact([first], { stamp: 1000 });
        }
        await d.copies.write(entries);
        // The copy is there, and the read that keeps it has not gone on.
        if (!meanwhile && writes('c/')) meanwhile = await answer(log, {});
      },
    };
    log = await start({ ...d, copies });
    await answer(log, {});
    const plain = await answer(await start(d, false), {});
    expect(plain.redacted).toEqual([first]);
    expect(meanwhile).toEqual(plain);
    expect(await answer(log, {})).toEqual(plain);
  });

  it('are not read when one shows a record that is redacted', async () => {
    const d = device();
    const [first = ''] = await (await start(d, false)).append(drafts());
    const log = await start(d);
    let redacted = false;
    const copies: Engine = {
      ...d.copies,
      write: async (entries) => {
        await d.copies.write(entries);
        // The other program does not hear of it, and goes on to keep what it had opened.
        if (redacted || !entries.some(([k]) => k.startsWith('k/'))) return;
        redacted = true;
        await log.redact([first], { stamp: 1000 });
      },
    };
    await answer(await start({ ...d, copies }), {});
    const plain = await answer(await start(d, false), {});
    expect(plain.redacted).toEqual([first]);
    expect(await answer(log, {})).toEqual(plain);
  });

  it('that cannot be kept cost no answer', async () => {
    const d = device();
    const copies = { ...memoryEngine(), write: () => Promise.reject(new Error('disk full')) };
    const log = await start({ ...d, copies });
    await log.append(drafts());
    expect((await answer(log, {})).rows).toHaveLength(COUNT);
  });
});
