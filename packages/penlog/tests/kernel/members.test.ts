import { readFileSync } from 'node:fs';

import { sha256Bytes, sha256Hex } from '@cosys/crypto';
import { gen, mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { NOT_YET } from '../../src/kernel/log.ts';
import { changeOf, Groups, inEpoch, MEMBERSHIP, type Changes, type Epoch } from '../../src/kernel/members.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';

type Head = Pick<Rec, 'id' | 'concept' | 'author' | 'refs'>;
const everyone = (): boolean => true;
const change = (author: string, from: Epoch | null, to: Changes): Head => {
  const refs = changeOf(from, to);
  const id = sha256Hex(new TextEncoder().encode(JSON.stringify([author, refs]))).slice(0, 12);
  return { id, concept: MEMBERSHIP, author, refs };
};
const said = (x: unknown): string =>
  x === null ? 'yes' : x === NOT_YET ? 'not yet' : `no: ${String(x)}`;
const sorted = (xs: Iterable<string>): string[] => [...xs].sort();
const shown = (e: Epoch | null) =>
  e && { members: sorted(e.members), managers: sorted(e.managers), heads: e.heads };

const PEOPLE = ['ana', 'bo', 'cy', 'dee', 'eve'];

/** What several devices might write, each from what some of the changes so far say, and some of it not allowed. */
function draw(r: () => number): Head[] {
  const groups = new Groups(everyone);
  const out: Head[] = [change('ana', null, { adds: ['cy'], manages: ['bo'] })];
  groups.learn(out);
  const some = (p: number): string[] => PEOPLE.filter(() => r() < p);
  for (let i = 0; i < gen.int(1, 9)(r); i++) {
    const from = groups.epoch(
      out
        .filter((_, j) => j === 0 || (r() < 0.5 && groups.epoch([out[j]?.id as string])))
        .map((x) => x.id),
    );
    if (!from) continue;
    const author =
      r() < 0.8 && from.managers.size > 0
        ? gen.pick(sorted(from.managers))(r)
        : gen.pick(PEOPLE)(r);
    const next =
      r() < 0.15
        ? change(author, from, { removes: [author] })
        : change(author, from, { adds: some(0.2), manages: some(0.15), removes: some(0.2) });
    if (out.some((x) => x.id === next.id)) continue;
    out.push(next);
    groups.learn([next]);
  }
  return out;
}

/** The rules read off their definition, with no thought for speed. `null` for a set that is not all there. */
function plainly(all: readonly Head[]) {
  const byId = new Map(all.map((x) => [x.id, x]));
  const to = (x: Head, role: string): string[] =>
    x.refs.filter((y) => y.role === role).map((y) => y.target);
  const past = (id: string): Set<string> =>
    new Set([id, ...to(byId.get(id) as Head, 'knows').flatMap((y) => [...past(y)])]);
  const before = (id: string): Set<string> => {
    const out = past(id);
    out.delete(id);
    return out;
  };
  const manages = (x: Head): string[] => [
    ...to(x, 'manages'),
    ...(to(x, 'knows').length === 0 ? [x.author] : []),
  ];
  const removals = (set: Set<string>, who: string): string[] =>
    [...set].filter((id) => to(byId.get(id) as Head, 'removes').includes(who));
  const by = (
    set: Set<string>,
    whole: Set<string>,
    who: string,
    which: (x: Head) => string[],
  ): boolean =>
    [...set].some(
      (id) =>
        which(byId.get(id) as Head).includes(who) &&
        removals(set, who).every((x) => past(id).has(x)) &&
        counts(id, whole),
    );
  const counts = (id: string, set: Set<string>): boolean => {
    const x = byId.get(id) as Head;
    if (to(x, 'knows').length === 0) return true;
    const apart = removals(set, x.author).some((y) => !past(id).has(y) && !past(y).has(id));
    return !apart && by(before(id), set, x.author, manages);
  };
  return (heads: readonly string[]) => {
    const set = new Set(heads.flatMap((id) => [...past(id)]));
    const people = new Set([...PEOPLE, ...all.map((x) => x.author)]);
    const managers = sorted(people).filter((who) => by(set, set, who, manages));
    const members = sorted(people).filter((who) =>
      by(set, set, who, (x) => [...manages(x), ...to(x, 'adds')]),
    );
    return { members, managers };
  };
}

const shuffled = <T>(xs: readonly T[], r: () => number): T[] =>
  xs
    .map((x) => [r(), x] as const)
    .sort(([a], [b]) => a - b)
    .map(([, x]) => x);

describe('membership', () => {
  it('is what its rules say, in whatever order changes come, and is never answered another way', () => {
    const r = mulberry32(11);
    let refused = 0;
    let apart = 0;
    for (let run = 0; run < 300; run++) {
      const all = draw(r);
      const first = new Groups(everyone);
      const verdicts = all.map((x) => said(first.mayWrite(x)));
      refused += verdicts.filter((x) => x.startsWith('no')).length;
      const good = all.filter((_, i) => verdicts[i] === 'yes');
      const rules = plainly(good);
      const sets = [good, ...Array.from({ length: 4 }, () => good.filter(() => r() < 0.4))]
        .map((xs) => xs.map((x) => x.id))
        .filter((xs) => xs.length > 0);
      for (const ids of sets) {
        const { members, managers } = shown(first.epoch(ids)) as NonNullable<
          ReturnType<typeof shown>
        >;
        expect({ members, managers }).toEqual(rules(ids));
        const heads = first.epoch(ids)?.heads as string[];
        expect(shown(first.epoch(heads))).toEqual(shown(first.epoch(ids)));
        // Who may write in an epoch is asked of a record, as each change arrives elsewhere in another order.
        const other = new Groups(everyone);
        const note = (author: string): Head => ({
          id: 'x',
          concept: 'note@1',
          author,
          refs: ids.map((target) => ({ role: 'epoch', target })),
        });
        const answers = PEOPLE.map(() => new Set<string>());
        for (const x of shuffled(all, r)) {
          PEOPLE.forEach((p, i) => answers[i]?.add(said(other.mayWrite(note(p)))));
          other.mayWrite(x);
        }
        PEOPLE.forEach((p, i) => {
          const last = said(other.mayWrite(note(p)));
          expect(last.startsWith(members.includes(p) ? 'yes' : 'no')).toBe(true);
          expect(
            [...(answers[i] as Set<string>)].filter((x) => x !== 'not yet' && x !== last),
          ).toEqual([]);
        });
        expect(all.map((x) => said(other.mayWrite(x)).slice(0, 3))).toEqual(
          verdicts.map((x) => x.slice(0, 3)),
        );
      }
      const [a, b] = [first.epoch(sets[1] ?? []), first.epoch(sets[2] ?? [])];
      if (!a || !b) continue;
      const both = first.epoch([...a.heads, ...b.heads]) as Epoch;
      expect(['contains', 'same']).toContain(first.orderOf(both, a));
      expect(['within', 'same']).toContain(first.orderOf(b, both));
      if (first.orderOf(a, b) === 'apart') apart++;
    }
    expect(refused).toBeGreaterThan(50);
    expect(apart).toBeGreaterThan(20);
  });

  it('lets two managers change a group apart, and the next change knows both', () => {
    const groups = new Groups(everyone);
    const add = (x: Head): Epoch => {
      expect(said(groups.mayWrite(x))).toBe('yes');
      return groups.epoch([x.id]) as Epoch;
    };
    const start = add(change('ana', null, { manages: ['bo'], adds: ['cy'] }));
    const [one, two] = [
      add(change('ana', start, { adds: ['dee'] })),
      add(change('bo', start, { removes: ['cy'] })),
    ];
    expect(groups.orderOf(one, two)).toBe('apart');
    const now = groups.now(start.group) as Epoch;
    expect(shown(now)).toEqual({
      members: ['ana', 'bo', 'dee'],
      managers: ['ana', 'bo'],
      heads: sorted([one.heads[0] as string, two.heads[0] as string]),
    });
    // Added again apart from a removal, somebody stays out. Added by one who knew of it, they are back.
    add(change('ana', one, { adds: ['cy'] }));
    expect(groups.now(start.group)?.members.has('cy')).toBe(false);
    const back = add(change('ana', groups.now(start.group), { adds: ['cy'] }));
    expect(back.members.has('cy')).toBe(true);
    // Removed and added in one change, a manager stays as a member.
    const less = add(change('ana', back, { removes: ['bo'], adds: ['bo'] }));
    expect([less.members.has('bo'), less.managers.has('bo')]).toEqual([true, false]);
  });

  it('lets nobody in through a manager who is out', () => {
    const groups = new Groups(everyone);
    const start = change('ana', null, { manages: ['bo'] });
    groups.learn([start]);
    const from = groups.epoch([start.id]) as Epoch;
    const out = change('ana', from, { removes: ['bo'] });
    const friend = change('bo', from, { manages: ['eve'] });
    groups.learn([friend]);
    const more = change('eve', groups.epoch([friend.id]), { adds: ['dee'] });
    groups.learn([more]);
    expect(groups.now(start.id)?.members.has('dee')).toBe(true);
    groups.learn([out]);
    expect(sorted(groups.now(start.id)?.members ?? [])).toEqual(['ana']);
    // It stood in the epoch its author knew, and still does.
    expect(groups.epoch([more.id])?.members.has('dee')).toBe(true);
    for (const [x, why] of [
      [change('cy', from, { adds: ['cy'] }), 'did not manage'],
      [change('bo', groups.epoch([out.id]), { adds: ['bo'] }), 'did not manage'],
      [change('ana', from, { removes: ['ana', 'bo'] }), 'without a manager'],
      [change('ana', null, { removes: ['bo'] }), 'nobody to remove'],
    ] as const)
      expect(said(groups.mayWrite(x))).toContain(why);
  });

  it('keeps the changes of a group in a sealed log, and turns away who never belonged', async () => {
    const signer = (name: string) => signerOf(sha256Bytes(new TextEncoder().encode(name)));
    const key = async (name: string) => signer(name).author;
    const [ana, bo, eve] = [await key('ana'), await key('bo'), await key('eve')];
    const open = async (name: string, trusts = (_: string, by: string) => by === ana) => {
      const groups = new Groups(trusts);
      const log = await SealedLog.open({
        content: anything,
        engine: memoryEngine(),
        vault: memoryVault(),
        signer: signer(name),
        door: (r) => groups.mayWrite(r),
      });
      return { groups, log };
    };
    const draft = (concept: string, refs: Rec['refs']) => ({
      concept,
      entity: 'thing',
      stamp: 1,
      refs,
      body: {},
    });
    const a = await open('ana');
    const [start] = (await a.log.append([draft(MEMBERSHIP, changeOf(null, { adds: [bo] }))])) as [
      string,
    ];
    const first = a.groups.now(start) as Epoch;
    const remote = memoryRemote();
    const b = await open('bo');
    await a.log.push(remote);
    await b.log.pull(remote);
    await b.log.append([draft('note@1', inEpoch(b.groups.now(start) as Epoch))]);
    await a.log.append([draft(MEMBERSHIP, changeOf(first, { removes: [bo] }))]);
    await expect(b.log.append([draft('note@1', [])])).rejects.toThrow('names no epoch');
    // Bo has not heard of the removal, and the note names the epoch Bo knew. It is taken, and shows as such.
    await b.log.append([draft('note@1', inEpoch(first))]);
    await b.log.push(remote);
    const e = await open('eve', everyone);
    await e.log.pull(remote);
    await expect(e.log.append([draft('note@1', inEpoch(first))])).rejects.toThrow('did not belong');
    // A group of Eve's own is not one that Ana's log takes.
    const [own] = (await e.log.append([draft(MEMBERSHIP, changeOf(null, {}))])) as [string];
    await e.log.append([draft('note@1', inEpoch(e.groups.now(own) as Epoch))]);
    await e.log.push(remote);
    let pulled = await a.log.pull(remote);
    if (pulled.waiting.length > 2) pulled = await a.log.pull(remote, pulled.place);
    expect(pulled.waiting).toHaveLength(2);
    expect((await a.log.scan({ concepts: ['note@1'] })).map((x) => x.author)).toEqual([bo, bo]);
    expect(await a.log.scan({ concepts: ['note@1'], targets: [own] })).toEqual([]);
    expect(eve).not.toBe(bo);
    // Opened again, a log reads the changes it holds.
    const again = new Groups(everyone);
    again.learn(await a.log.scan({ concepts: [MEMBERSHIP] }));
    expect(shown(again.now(start))).toEqual(shown(a.groups.now(start)));
  });

  it('answers as the vectors say, which the Rust crate is held to as well', () => {
    const file = new URL('../../vectors/members.json', import.meta.url);
    const r = mulberry32(73);
    const made = Array.from({ length: 60 }, () => {
      const changes = draw(r);
      const groups = new Groups(everyone);
      const answers = changes.map((x) => said(groups.mayWrite(x)));
      const good = changes.filter((_, i) => answers[i] === 'yes').map((x) => x.id);
      const epochs = [good, ...good.map((id) => [id])].map((of) => ({
        of,
        ...shown(groups.epoch(of)),
      }));
      return { changes, answers, epochs };
    });
    expect(made).toEqual(JSON.parse(readFileSync(file, 'utf8')));
  });
});
