import { readFileSync } from 'node:fs';

import { sha256Hex } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import {
  changeOf,
  Groups,
  inEpoch,
  MEMBERSHIP,
  memoryEngine,
  memoryRemote,
  memoryVault,
  NOT_YET,
  PenLog,
  reportOf,
  signerOf,
  STOLEN_KEY,
  StolenKeys,
  type Engine,
  type Epoch,
  type Vault,
} from '../../src/index.ts';
import { anything } from '../../src/testing.ts';

type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'refs'>;

const head = (concept: string, author: string, refs: Rec['refs'], n = 0): Head => ({
  id: sha256Hex(new TextEncoder().encode(JSON.stringify([concept, author, refs, n]))).slice(0, 12),
  concept,
  author,
  refs,
});
const said = (x: unknown): string =>
  x === null ? 'yes' : x === NOT_YET ? 'not yet' : `no: ${String(x)}`;
const MAY = ['ana', 'bo', 'paper'];
const fresh = () => new StolenKeys((r) => (MAY.includes(r.author) ? null : 'may not report'));

/** Notes by a few people, and reports that name some of them. */
function draw(r: () => number): Head[] {
  const out = Array.from({ length: gen.int(4, 12)(r) }, (_, n) =>
    head(
      gen.pick(['note@1', 'note@1', 'key-move@1', MEMBERSHIP])(r),
      gen.pick(['ana', 'cy', 'dee'])(r),
      [],
      n,
    ),
  );
  const some = (p: number) => out.filter(() => r() < p).map((x) => x.id);
  for (let i = gen.int(1, 4)(r); i > 0; i--) {
    const [refs] = reportOf(gen.pick(['cy', 'dee', 'bo'])(r), {
      counts: some(0.3),
      refuses: some(0.3),
    });
    out.push(head(STOLEN_KEY, gen.pick(['bo', 'paper', 'cy'])(r), refs as Rec['refs'], i));
  }
  out.push(head(STOLEN_KEY, 'paper', []));
  return out;
}

const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const [ana, bo, paper] = [1, 2, 9].map((n) => signer(n).author) as [string, string, string];

async function device(n: number, kept: { engine?: Engine; vault?: Vault; copies?: Engine } = {}) {
  const groups = new Groups((_, by) => by === paper);
  const stolen = new StolenKeys((r) => groups.mayManage(r));
  const engine = kept.engine ?? memoryEngine();
  const vault = kept.vault ?? memoryVault();
  const log = await PenLog.open({
    engine,
    vault,
    ...(kept.copies && { copies: kept.copies }),
    signer: signer(n),
    door: (r) => (r.concept === 'key-move@1' ? null : groups.mayWrite(r)),
    content: anything,
    stolen,
  });
  groups.learn(await log.scan({ concepts: [MEMBERSHIP] }));
  const say = (concept: string, stamp: number, refs: Rec['refs'], text = '') =>
    log.append([{ concept, entity: text && 'thing', stamp, refs, body: { text } }]);
  return { log, groups, stolen, engine, vault, say };
}
type Device = Awaited<ReturnType<typeof device>>;
const texts = async (d: Device) =>
  (await d.log.scan({ concepts: ['note@1'] })).flatMap((r) => {
    const { text } = r.body as { text?: string };
    return text === undefined ? [] : [text];
  });

/** A person with a key on paper, and two devices that wrote a note each. */
async function begun(more: { copies?: Engine } = {}) {
  const [p, a, b] = [await device(9), await device(1, more), await device(2)];
  const [group] = (await p.say(MEMBERSHIP, 1, changeOf(null, { adds: [ana, bo] }))) as [string];
  const remote = memoryRemote();
  const level = async (...all: Device[]) => {
    for (const d of all) await d.log.push(remote);
    for (const d of all) await d.log.pull(remote);
    for (const d of all) await d.log.push(remote);
    for (const d of all) await d.log.pull(remote);
  };
  await level(p, a, b);
  const epoch = inEpoch(p.groups.now(group) as Epoch);
  return { p, a, b, epoch, level };
}
const keysTo = async (from: Device, to: Device, ids: readonly string[]) =>
  to.log.accept(await from.log.keys(ids));

describe('a stolen key', () => {
  it('says the same in any order, once whoever reports is not reported', () => {
    for (let seed = 0; seed < 300; seed++) {
      const r = mulberry32(seed);
      const all = draw(r).filter((x) => x.concept !== STOLEN_KEY || x.author === 'paper');
      const run = (order: readonly Head[]) => {
        const keys = fresh();
        keys.learn(order.filter((x) => x.concept === STOLEN_KEY));
        return all.map((x) => keys.settled(x));
      };
      const shuffled = [...all].sort(() => r() - 0.5);
      expect(run(shuffled)).toEqual(run(all));
    }
  });

  it('takes nothing back that was counted', () => {
    for (let seed = 0; seed < 300; seed++) {
      const all = draw(mulberry32(seed));
      const keys = fresh();
      const notes = all.filter((x) => x.concept !== STOLEN_KEY);
      let before = new Set<string>();
      for (const report of all.filter((x) => x.concept === STOLEN_KEY)) {
        keys.learn([report]);
        const counted = new Set(
          notes.filter((x) => keys.has(x.author) && keys.settled(x) === 'counts').map((x) => x.id),
        );
        expect([...before].filter((id) => !counted.has(id))).toEqual([]);
        before = counted;
      }
    }
  });

  it('answers as the vectors say, which the Rust crate is held to as well', () => {
    const file = new URL('../../vectors/stolen.json', import.meta.url);
    const r = mulberry32(93);
    const made = Array.from({ length: 60 }, () => {
      const records = draw(r);
      const keys = fresh();
      const answers = records.map((x) => {
        const answer = keys.mayWrite(x, () => null);
        if (answer === null) keys.learn([x]);
        return said(answer);
      });
      return { records, answers, settled: records.map((x) => keys.settled(x)) };
    });
    expect(made).toEqual(JSON.parse(readFileSync(file, 'utf8')));
  });

  it('leaves what was held, and holds back what comes later until it is counted', async () => {
    const { p, a, b, epoch, level } = await begun();
    const [early] = (await b.say('note@1', 2, epoch, 'early')) as [string];
    await level(p, a, b);
    await keysTo(b, a, [early]);
    const held = await p.log.signedBy(bo);
    expect(held).toEqual({ counts: [early], unsettled: [] });
    const [refs] = reportOf(bo, held);
    await p.say(STOLEN_KEY, 3, [...(refs as Rec['refs']), ...epoch]);
    // Whoever has the key goes on writing, and has not heard.
    const [late] = (await b.say('note@1', 4, epoch, 'late')) as [string];
    await level(p, a);
    const remote = memoryRemote();
    await b.log.push(remote);
    const pulled = await a.log.pull(remote);
    expect(pulled.waiting).toHaveLength(1);
    expect(await texts(a)).toEqual(['early']);
    expect(await a.log.explain(late)).toMatchObject({ state: 'waiting' });
    // A new device learns of the report first, and still takes what it counts.
    const c = await device(1);
    await level(p, c);
    expect((await c.log.scan({ ids: [early] })).length).toBe(1);

    const [more] = reportOf(bo, { counts: [late] });
    await p.say(STOLEN_KEY, 5, [...(more as Rec['refs']), ...epoch]);
    await level(p, a);
    expect((await a.log.pull(remote, pulled.place)).waiting).toEqual([]);
    await keysTo(b, a, [late]);
    expect((await texts(a)).sort()).toEqual(['early', 'late']);
  });

  it('holds back what comes next on the device that reported it, before anything is read there', async () => {
    const { p, b, epoch } = await begun();
    const [refs] = reportOf(bo) as [Rec['refs']];
    const [late] = (await b.say('note@1', 2, epoch, 'late')) as [string];
    const remote = memoryRemote();
    await b.log.push(remote);
    await p.say(STOLEN_KEY, 3, [...refs, ...epoch]);
    expect(await p.log.pull(remote)).toMatchObject({ taken: 0, waiting: [expect.any(String)] });
    expect(await p.log.explain(late)).toMatchObject({ state: 'waiting' });
  });

  it('is reported by a manager and by nobody else', async () => {
    const { a, b, epoch } = await begun();
    const [about] = reportOf(bo) as [Rec['refs']];
    await expect(a.say(STOLEN_KEY, 2, [...about, ...epoch])).rejects.toThrow('did not manage');
    await expect(b.say(STOLEN_KEY, 2, [...about, ...epoch])).rejects.toThrow('by another');
  });

  it.each(['', 'with copies'])(
    'closes what a report refuses, and opens it when another counts it %s',
    async (copies) => {
      const { p, a, b, epoch, level } = await begun(copies ? { copies: memoryEngine() } : {});
      const ids: string[] = [];
      for (let i = 0; i < 260; i++) ids.push(...(await b.say('note@1', i, epoch, `n${i}`)));
      await b.log.cut('note@1');
      await level(b, a, p);
      await keysTo(b, a, ids);
      expect(await texts(a)).toHaveLength(260);
      const [refs] = reportOf(bo, { counts: ids.slice(1), refuses: ids.slice(0, 1) });
      await p.say(STOLEN_KEY, 300, [...(refs as Rec['refs']), ...epoch]);
      await level(p, a);
      expect(await texts(a)).toHaveLength(259);
      expect(await a.log.explain(ids[0] as string)).toMatchObject({ state: 'invalid' });
      const again = await device(1, { engine: a.engine, vault: a.vault });
      expect(await texts(again)).toHaveLength(259);
      // The tile that has it comes to a new device whole.
      const c = await device(1);
      await level(p, a, c);
      expect(await c.log.scan({ concepts: ['note@1'] })).toHaveLength(260);
      const [back] = reportOf(bo, { counts: ids });
      await p.say(STOLEN_KEY, 301, [...(back as Rec['refs']), ...epoch]);
      await level(p, a);
      expect(await texts(a)).toHaveLength(260);
    },
  );

  it('has its erasures undone by a report and the keys of a backup', async () => {
    const { p, a, b, epoch, level } = await begun({ copies: memoryEngine() });
    const [note] = (await b.say('note@1', 2, epoch, 'kept')) as [string];
    await level(b, a, p);
    await keysTo(b, a, [note]);
    const backup = await a.log.keys([note]);
    await b.log.redact([note], { stamp: 3 });
    await level(b, a, p);
    expect(await texts(a)).toEqual([]);
    expect(await a.log.explain(note)).toMatchObject({ state: 'redacted' });
    // While the erasure counts the key is refused.
    expect(await a.log.accept(backup)).toMatchObject({ taken: 0 });
    const [move] = (await a.log.scan({ concepts: ['key-move@1'] })).map((r) => r.id);
    const [refs] = reportOf(bo, { counts: [note], refuses: [move as string] });
    await p.say(STOLEN_KEY, 4, [...(refs as Rec['refs']), ...epoch]);
    await level(p, a);
    expect(await a.log.explain(note)).toMatchObject({ state: 'sealed' });
    expect(await a.log.accept(backup)).toMatchObject({ taken: 1 });
    expect(await texts(a)).toEqual(['kept']);
    const again = await device(1, { engine: a.engine, vault: a.vault });
    expect(await texts(again)).toEqual(['kept']);
    // Counted after all, the erasure closes it again.
    const [count] = reportOf(bo, { counts: [move as string] });
    await p.say(STOLEN_KEY, 5, [...(count as Rec['refs']), ...epoch]);
    await level(p, again);
    expect(await again.log.explain(note)).toMatchObject({ state: 'redacted' });
    expect((await again.vault.get([note])).size).toBe(0);
  });

  it('may redact nothing once it is reported', async () => {
    const { p, a, b, epoch, level } = await begun();
    const [note] = (await b.say('note@1', 2, epoch, 'kept')) as [string];
    await level(b, a, p);
    await keysTo(b, a, [note]);
    const [refs] = reportOf(bo, { counts: [note] });
    await p.say(STOLEN_KEY, 3, [...(refs as Rec['refs']), ...epoch]);
    await level(p, a);
    await b.log.redact([note], { stamp: 4 });
    const remote = memoryRemote();
    await b.log.push(remote);
    expect((await a.log.pull(remote)).waiting).toHaveLength(1);
    expect(await texts(a)).toEqual(['kept']);
  });
});
