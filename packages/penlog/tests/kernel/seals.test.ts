import { readFileSync } from 'node:fs';

import { sha256Bytes, sha256Hex } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { NOT_YET } from '../../src/kernel/log.ts';
import { changeOf, Groups, inEpoch, MEMBERSHIP, type Epoch } from '../../src/kernel/members.ts';
import { orderOf } from '../../src/kernel/order.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import {
  SEAL,
  sealOf,
  Seals,
  STAMP,
  stampOf,
  Quorum,
  Witnesses,
  type SealedList,
  type SealRule,
} from '../../src/kernel/seals.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';

type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'stamp' | 'refs'>;
const OFFICE = 'office';
const SIGNERS = ['ana', 'bo', 'cy'];
const WITNESSES = Witnesses.of(['wen', 'xi', 'yu', 'ana', 'eve'], 2);
const NOTES = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6'];
const twoOfThree = (of: string): Quorum | null => (of === OFFICE ? Quorum.of(SIGNERS, 2) : null);

/** Two rules that an app might add. The Rust test has the same two. */
const ADDED: readonly SealRule[] = [
  {
    name: 'signers only',
    judge: (s) => (SIGNERS.includes(s.author) ? null : 'its author is no signer'),
  },
  {
    name: 'short',
    judge: ({ counts, refuses, before }) =>
      new Set([...counts, ...refuses, ...before.counts, ...before.refuses]).size > 3
        ? 'it says more than three things'
        : null,
  },
];

const record = (concept: string, author: string, stamp: number, refs: Rec['refs']): Head => ({
  id: sha256Hex(new TextEncoder().encode(JSON.stringify([concept, author, stamp, refs]))).slice(
    0,
    12,
  ),
  concept,
  author,
  stamp,
  refs,
});
const said = (x: unknown): string =>
  x === null ? 'yes' : x === NOT_YET ? 'not yet' : `no: ${String(x)}`;
const shuffled = <T>(xs: readonly T[], r: () => number): T[] =>
  xs
    .map((x) => [r(), x] as const)
    .sort(([a], [b]) => a - b)
    .map(([, x]) => x);

/** What several signers and witnesses might write. With `honest`, signers keep the promise that `mayAgree` asks for. */
function draw(r: () => number, honest: boolean): Head[] {
  const seals = new Seals(twoOfThree);
  const out: Head[] = [];
  const add = (x: Head): void => {
    if (out.some((y) => y.id === x.id)) return;
    out.push(x);
    seals.learn([x]);
  };
  const some = (xs: readonly string[], p: number): string[] => xs.filter(() => r() < p);
  for (let i = 0; i < gen.int(8, 26)(r); i++) {
    const made = out.filter((x) => x.concept === SEAL && seals.sealed(OFFICE, [x.id]));
    const kind = r();
    // Several share a time, and a stamp has to be from before it.
    const time = i >> 1;
    if (kind < 0.35) {
      const on = some(
        made.map((x) => x.id),
        0.6,
      );
      const from = on.length > 0 ? seals.sealed(OFFICE, on) : null;
      const counts = some(NOTES, 0.25);
      const refuses = some(NOTES, 0.15);
      const x = record(
        SEAL,
        gen.pick([...SIGNERS, 'eve'])(r),
        time,
        sealOf(OFFICE, from, { counts, refuses }),
      );
      if (honest) {
        const alone = new Seals(twoOfThree);
        alone.learn([...out, x]);
        if (alone.mayAgree(x.author, x.id) !== null) continue;
      }
      add(x);
    } else if (kind < 0.7 && made.length > 0) {
      const [who, seal] = [gen.pick(SIGNERS)(r), gen.pick(made)(r).id];
      if (honest && seals.mayAgree(who, seal) !== null) continue;
      add(record(STAMP, who, i, stampOf(OFFICE, { agrees: [seal] })));
    } else {
      const who = gen.pick([...WITNESSES.among])(r);
      add(record(STAMP, who, time, stampOf(OFFICE, { saw: [gen.pick(NOTES)(r)] })));
    }
  }
  return out;
}

/** The rules read off their definition, with no thought for speed. */
function plainly(all: readonly Head[]) {
  const to = (x: Head | undefined, role: string): string[] =>
    (x?.refs ?? []).filter((y) => y.role === role).map((y) => y.target);
  const byId = new Map(all.map((x) => [x.id, x]));
  const seals = all.filter((x) => x.concept === SEAL);
  const past = (id: string): string[] => [
    ...new Set([id, ...to(byId.get(id), 'extends').flatMap((x) => past(x))]),
  ];
  const answer = (ids: readonly string[], note: string): string | null => {
    const on = (role: string) => ids.some((id) => to(byId.get(id), role).includes(note));
    const [counts, refuses] = [on('counts'), on('refuses')];
    return counts && refuses ? 'contested' : counts ? 'counts' : refuses ? 'refused' : null;
  };
  const agrees = (who: string, id: string): boolean =>
    all.some(
      (x) =>
        x.author === who &&
        [...(x.concept === SEAL ? [x.id] : []), ...to(x, 'agrees')].some((y) =>
          past(y).includes(id),
        ),
    );
  const counting = seals
    .filter((s) => SIGNERS.filter((who) => agrees(who, s.id)).length >= 2)
    .map((s) => s.id);
  return {
    counting: [...counting].sort(),
    now: NOTES.map((n) => answer(counting, n)),
    asOf: (id: string) => NOTES.map((n) => answer(past(id), n)),
    leftOut: (id: string) =>
      NOTES.filter((n) => answer(past(id), n) === null).filter((n) => {
        const who = all
          .filter((x) => to(x, 'saw').includes(n) && x.stamp < (byId.get(id) as Head).stamp)
          .map((x) => x.author);
        const sealer = byId.get(id)?.author;
        const free = [...WITNESSES.among].filter((w) => w !== sealer && !SIGNERS.includes(w));
        return free.filter((w) => who.includes(w)).length >= 2;
      }),
  };
}

const state = (seals: Seals, ids: readonly string[]) => ({
  counting: ids.filter((id) => seals.isCounting(id)).sort(),
  now: NOTES.map((n) => seals.now(OFFICE, n)),
  asOf: ids.map((id) => NOTES.map((n) => seals.asOf(id, n))),
  leftOut: ids.map((id) => seals.leftOut(id, WITNESSES)),
  apart: seals.signedApart(OFFICE),
});

describe('seals', () => {
  it('say what their rules say, and nothing that arrives later takes an answer back', () => {
    const r = mulberry32(9);
    const met = { left: 0, contested: 0, refusals: 0, counting: 0 };
    for (let run = 0; run < 300; run++) {
      const all = draw(r, false);
      const first = new Seals(twoOfThree);
      const verdicts = all.map((x) => said(first.mayWrite(x)));
      const good = all.filter((_, i) => verdicts[i] === 'yes');
      const ids = good.filter((x) => x.concept === SEAL).map((x) => x.id);
      const rules = plainly(good);
      const end = state(first, ids);
      expect(end.counting).toEqual(rules.counting);
      expect(end.now).toEqual(rules.now);
      expect(end.asOf).toEqual(ids.map(rules.asOf));
      expect(end.leftOut.map((xs) => xs.map((x) => x.record))).toEqual(ids.map(rules.leftOut));
      met.refusals += verdicts.filter((x) => x.startsWith('no')).length;
      met.counting += end.counting.length;
      met.left += end.leftOut.flat().length;
      met.contested += end.now.filter((x) => x === 'contested').length;
      // Two that say both, or that count apart, take a signer who agreed to both.
      if (end.now.includes('contested')) expect(end.apart).not.toEqual([]);

      const other = new Seals(twoOfThree);
      let before = state(other, ids);
      for (const x of shuffled(all, r)) {
        other.mayWrite(x);
        const after = state(other, ids);
        for (const id of before.counting) expect(after.counting).toContain(id);
        before.now.forEach((was, i) => {
          if (was !== null) expect([was, 'contested']).toContain(after.now[i]);
        });
        before.asOf.forEach((was, i) =>
          was.forEach((y, j) => y !== null && expect(after.asOf[i]?.[j]).toBe(y)),
        );
        before.leftOut.forEach((was, i) => {
          for (const y of was)
            expect(after.leftOut[i]?.find((z) => z.record === y.record)?.stamps).toEqual(
              expect.arrayContaining([...y.stamps]),
            );
        });
        for (const y of before.apart) expect(after.apart.map((z) => z.by)).toContain(y.by);
        before = after;
      }
      expect({ ...before, apart: before.apart.map((x) => x.by) }).toEqual({
        ...end,
        apart: end.apart.map((x) => x.by),
      });
      expect(all.map((x) => said(other.mayWrite(x)))).toEqual(verdicts);
    }
    for (const n of Object.values(met)) expect(n).toBeGreaterThan(10);
  });

  it('that count never say opposite things while signers keep their promise', () => {
    const r = mulberry32(10);
    const met = { counting: 0, apart: 0 };
    for (let run = 0; run < 900; run++) {
      const all = draw(r, true);
      const seals = new Seals(twoOfThree);
      seals.learn(all);
      expect(seals.signedApart(OFFICE)).toEqual([]);
      expect(NOTES.map((n) => seals.now(OFFICE, n))).not.toContain('contested');
      const { heads, counts } = seals.sealed(OFFICE) as SealedList;
      if (counts.size > 0) met.counting++;
      for (const id of heads)
        expect(['same', 'contains']).toContain(
          orderOf(counts, (seals.sealed(OFFICE, [id]) as SealedList).counts),
        );
      if (heads.length < 2) continue;
      // Two can count and stand apart. The next one extends both, and it is never refused.
      met.apart++;
      const next = record(SEAL, 'dee', 99, sealOf(OFFICE, seals.sealed(OFFICE), {}));
      expect(said(seals.mayWrite(next))).toBe('yes');
    }
    expect(met.counting).toBeGreaterThan(100);
    expect(met.apart).toBeGreaterThan(5);
  });

  it('are refused for what they can never say', () => {
    const seals = new Seals(twoOfThree);
    const add = (who: string, on: readonly string[], what: Parameters<typeof sealOf>[2]): Head => {
      const x = record(SEAL, who, 5, sealOf(OFFICE, seals.sealed(OFFICE, on), what));
      expect(said(seals.mayWrite(x))).toBe('yes');
      return x;
    };
    const yes = add('ana', [], { counts: ['n1'] });
    const no = add('bo', [], { refuses: ['n1'] });
    const seal = (refs: Rec['refs']): string => said(seals.mayWrite(record(SEAL, 'cy', 6, refs)));
    const from = (ids: readonly string[]) => seals.sealed(OFFICE, ids);
    expect(seal(sealOf(OFFICE, from([yes.id]), { refuses: ['n1'] }))).toContain('both counts');
    expect(seal(sealOf(OFFICE, from([no.id]), { counts: ['n1'] }))).toContain('both counts');
    expect(seal(sealOf(OFFICE, from([yes.id, no.id]), {}))).toContain('both counts');
    expect(seal(sealOf(OFFICE, null, { counts: ['n2'], refuses: ['n2'] }))).toContain(
      'both counts',
    );
    expect(seal(sealOf('elsewhere', from([yes.id]), {}))).toContain('something else');
    expect(seal([])).toContain('one thing');
    expect(said(seals.mayWrite(record(STAMP, 'wen', 1, stampOf(OFFICE, {}))))).toContain(
      'names what',
    );
    expect(said(seals.mayWrite(record('note@1', 'eve', 1, [])))).toBe('yes');
    expect(seals.sealed('elsewhere', [yes.id])).toBeNull();
  });

  it('are never asked for by a quorum that half could meet, or that nobody could', () => {
    const made = (among: string[], need: number) => () => Quorum.of(among, need);
    // Half of the signers could let two seals count that share no signer.
    for (const [n, need] of [
      [2, 1],
      [4, 2],
    ] as const)
      expect(made(SIGNERS.concat('dee').slice(0, n), need)).toThrow('not more than half');
    for (const need of [0, -1, 1.5, Number.NaN, 4])
      expect(made(SIGNERS, need)).toThrow('never agree');
    // A key given twice is one.
    expect(made(['ana', 'ana'], 2)).toThrow('never agree');
    expect(made(['ana', 'ana'], 1)().among).toEqual(new Set(['ana']));
    expect(() => Witnesses.of([], 1)).toThrow('never agree');
    expect(Witnesses.of(['wen', 'xi'], 1).need).toBe(1);
    // @ts-expect-error made by `of` alone
    const loose: Quorum = { among: new Set(['ana', 'bo']), need: 1 };
    expect(loose).not.toBeInstanceOf(Quorum);
  });

  // One test for each provisional rule, by its number.
  describe('hold to their provisional rules', () => {
    const FOUR = ['ana', 'bo', 'cy', 'dee'];
    const setUp = (need: number, among: readonly string[] = FOUR) => {
      const seals = new Seals(() => Quorum.of(among, need));
      let time = 0;
      const seal = (who: string, on: readonly string[], what: Parameters<typeof sealOf>[2]) => {
        const x = record(SEAL, who, ++time, sealOf(OFFICE, seals.sealed(OFFICE, on), what));
        return { id: x.id, said: said(seals.mayWrite(x)) };
      };
      const agree = (who: string, id: string): void =>
        seals.learn([record(STAMP, who, ++time, stampOf(OFFICE, { agrees: [id] }))]);
      return { seals, seal, agree };
    };

    it('1. more than half of the signers', () => {
      const { seals, seal, agree } = setUp(3);
      const { id } = seal('ana', [], { counts: ['n1'] });
      agree('bo', id);
      // Agreeing twice, or a stranger's agreeing, adds nothing.
      agree('bo', id);
      agree('eve', id);
      expect([seals.isCounting(id), seals.now(OFFICE, 'n1')]).toEqual([false, null]);
      agree('cy', id);
      expect([seals.isCounting(id), seals.now(OFFICE, 'n1')]).toEqual([true, 'counts']);

      // Fewer cannot be asked for.
      expect(() => Quorum.of(FOUR, 2)).toThrow('not more than half');
    });

    it('2. what a seal says is never taken back', () => {
      const { seals, seal } = setUp(3);
      const { id } = seal('ana', [], { counts: ['n1'] });
      expect(seal('ana', [id], { refuses: ['n1'] }).said).toContain('both counts and refuses n1');
      expect(seals.asOf(id, 'n1')).toBe('counts');
    });

    it('3. what no counting seal names stays unsettled', () => {
      const { seals, seal, agree } = setUp(3);
      const { id } = seal('ana', [], { counts: ['n1'] });
      for (const who of FOUR) agree(who, id);
      expect(seals.now(OFFICE, 'late')).toBeNull();
      const next = seal('bo', [id], { refuses: ['late'] }).id;
      expect(seals.now(OFFICE, 'late')).toBeNull();
      for (const who of FOUR) agree(who, next);
      expect(seals.now(OFFICE, 'late')).toBe('refused');
    });

    it('4. a signer agrees only to what contains all they agreed to', () => {
      const { seals, seal, agree } = setUp(3);
      const [one, two] = [
        seal('ana', [], { counts: ['n1'] }).id,
        seal('bo', [], { counts: ['n2'] }).id,
      ];
      agree('cy', one);
      expect(seals.mayAgree('cy', two)).toContain(one);
      const both = seal('bo', [one, two], {}).id;
      expect(seals.mayAgree('cy', both)).toBeNull();
      expect(seals.signedApart(OFFICE)).toEqual([]);
      // No door can stop it, since which came first depends on who asks. It is shown instead.
      agree('cy', two);
      expect(seals.signedApart(OFFICE).map((x) => x.by)).toEqual(['cy']);
    });

    it('5. signers split over opposite seals begin another name', () => {
      const { seals, seal, agree } = setUp(3);
      const [yes, no] = [
        seal('ana', [], { counts: ['n1'] }).id,
        seal('bo', [], { refuses: ['n1'] }).id,
      ];
      agree('cy', yes);
      agree('dee', no);
      for (const [who, other] of [
        ['ana', no],
        ['cy', no],
        ['bo', yes],
        ['dee', yes],
      ] as const)
        expect(seals.mayAgree(who, other)).not.toBeNull();
      expect(seal('ana', [yes, no], {}).said).toContain('both counts and refuses n1');
      expect(seals.now(OFFICE, 'n1')).toBeNull();
      const anew = record(SEAL, 'ana', 9, sealOf('office, anew', null, { counts: ['n1'] }));
      seals.learn([
        anew,
        ...['bo', 'cy'].map((who) =>
          record(STAMP, who, 9, stampOf('office, anew', { agrees: [anew.id] })),
        ),
      ]);
      expect(seals.now('office, anew', 'n1')).toBe('counts');
    });
  });

  it('take rules that an app adds, which refuse more and answer alike in any order', () => {
    const file = new URL('../../vectors/seals.json', import.meta.url);
    const added = new URL('../../vectors/seal-rules.json', import.meta.url);
    const cases = JSON.parse(readFileSync(file, 'utf8')) as {
      records: Head[];
      answers: string[];
    }[];
    const r = mulberry32(75);
    const made = cases.map(({ records, answers }) => {
      const [first, other] = [new Seals(twoOfThree, ADDED), new Seals(twoOfThree, ADDED)];
      const now = records.map((x) => said(first.mayWrite(x)));
      now.forEach((x, i) => {
        // The reason may be another, but nothing refused before is let in.
        if (answers[i]?.startsWith('no')) expect(x).toMatch(/^no: /);
      });
      other.learn(shuffled(records, r));
      expect(records.map((x) => said(other.mayWrite(x)))).toEqual(now);
      expect(state(other, [])).toEqual(state(first, []));
      return now;
    });
    const all = made.flat();
    for (const { name } of ADDED)
      expect(all.filter((x) => x.startsWith(`no: ${name}: `)).length).toBeGreaterThan(10);
    expect(made).toEqual(JSON.parse(readFileSync(added, 'utf8')));
  });

  it('settle what a removed member signed under an old epoch', async () => {
    const signer = (name: string) => signerOf(sha256Bytes(new TextEncoder().encode(name)));
    const [ana, bo, cy, wen] = (await Promise.all(
      ['ana', 'bo', 'cy', 'wen'].map(async (n) => signer(n).author),
    )) as [string, string, string, string];
    const remote = memoryRemote();
    const open = async (name: string) => {
      const groups = new Groups((_, by) => by === ana);
      const seals = new Seals(() => Quorum.of([ana, bo], 2));
      const log = await SealedLog.open({
        content: anything,
        engine: memoryEngine(),
        vault: memoryVault(),
        signer: signer(name),
        door: (r) => groups.mayWrite(r) ?? seals.mayWrite(r),
      });
      const write = async (concept: string, stamp: number, refs: Rec['refs']): Promise<string> => {
        const [id] = await log.append([{ concept, entity: 'thing', stamp, refs, body: {} }]);
        await log.push(remote);
        return id as string;
      };
      return { groups, seals, log, write, pull: () => log.pull(remote) };
    };
    const [a, b, c, w] = (await Promise.all(['ana', 'bo', 'cy', 'wen'].map(open))) as [
      Awaited<ReturnType<typeof open>>,
      Awaited<ReturnType<typeof open>>,
      Awaited<ReturnType<typeof open>>,
      Awaited<ReturnType<typeof open>>,
    ];
    const team = await a.write(MEMBERSHIP, 1, changeOf(null, { manages: [bo], adds: [cy, wen] }));
    for (const x of [b, c, w]) await x.pull();
    const first = c.groups.now(team) as Epoch;
    const early = await c.write('note@1', 2, inEpoch(first));
    await w.pull();
    await w.write(STAMP, 3, [...stampOf(team, { saw: [early] }), ...inEpoch(first)]);
    await a.pull();
    await a.write(MEMBERSHIP, 4, changeOf(a.groups.now(team), { removes: [cy] }));
    // Cy is out, and writes a note that claims an earlier time.
    const late = await c.write('note@1', 2, inEpoch(first));
    for (const x of [a, b, w]) await x.pull();
    const now = inEpoch(a.groups.now(team) as Epoch);
    const seal = await a.write(SEAL, 5, [...sealOf(team, null, { refuses: [late] }), ...now]);
    await b.pull();
    // The witness had seen the early note, so Bo can tell that the seal forgot it, and Ana seals it too.
    expect(b.seals.leftOut(seal, Witnesses.of([wen], 1)).map((x) => x.record)).toEqual([early]);
    const next = await a.write(SEAL, 6, [
      ...sealOf(team, a.seals.sealed(team, [seal]), { counts: [early] }),
      ...now,
    ]);
    await b.pull();
    expect(b.seals.leftOut(next, Witnesses.of([wen], 1))).toEqual([]);
    expect(b.seals.now(team, late)).toBeNull();
    expect(b.seals.mayAgree(bo, next)).toBeNull();
    await b.write(STAMP, 7, [...stampOf(team, { agrees: [next] }), ...now]);
    await w.pull();
    expect([w.seals.now(team, early), w.seals.now(team, late)]).toEqual(['counts', 'refused']);
    // Opened again, a log reads what it holds, in the order that its tiles are in.
    const again = new Seals(() => Quorum.of([ana, bo], 2));
    again.learn(await w.log.scan({ concepts: [STAMP, SEAL] }));
    expect(again.sealed(team)).toEqual(w.seals.sealed(team));
  });

  it('answer as the vectors say, which the Rust crate is held to as well', () => {
    const file = new URL('../../vectors/seals.json', import.meta.url);
    const r = mulberry32(74);
    const made = Array.from({ length: 60 }, () => {
      const records = draw(r, false);
      const seals = new Seals(twoOfThree);
      const answers = records.map((x) => said(seals.mayWrite(x)));
      const ids = records
        .filter((x, i) => x.concept === SEAL && answers[i] === 'yes')
        .map((x) => x.id);
      const mayAgree = ids.map((id) => SIGNERS.map((who) => seals.mayAgree(who, id) === null));
      const { heads, counts, refuses } = seals.sealed(OFFICE) as SealedList;
      return {
        records,
        answers,
        seals: ids,
        ...state(seals, ids),
        apart: seals.signedApart(OFFICE).map((x) => x.by),
        mayAgree,
        sealed: { heads, counts: [...counts].sort(), refuses: [...refuses].sort() },
      };
    });
    expect(made).toEqual(JSON.parse(readFileSync(file, 'utf8')));
  });
});
