/** The latest versions kept between reads are those of a pass over every version, whatever came and in any order. */
import { sha256Bytes } from '@cosys/crypto';
import { mulberry32, type Rec } from '@cosys/meta';
import { describe, expect, it, vi } from 'vitest';

import {
  memoryEngine,
  memoryRemote,
  memoryVault,
  PenLog,
  signerOf,
  type Draft,
  type SealedLog,
} from '../../src/index.ts';
import { heads } from '../../src/user/modes.ts';
import { newestOf } from '../../src/user/newest.ts';

const opened = (name: string): Promise<SealedLog> =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(sha256Bytes(new TextEncoder().encode(name))),
    door: () => null,
    content: (_concept, x) => x,
  });
const CONCEPTS = ['visit@1', 'other@1'];
/** The ids of these that can be read. What cannot stands among those about nobody. */
const idsIn = ({ value }: { readonly value: readonly Rec[] }): string =>
  value
    .filter((r) => !Object.keys(r.body as object).some((field) => field.startsWith('@')))
    .map((r) => r.id)
    .join(' ');
const ENTITIES = ['a', 'b', 'c', ''];

describe('the latest versions of an entity', () => {
  it('are those of a pass over every version, whatever came', async () => {
    const seen = {
      replaced: 0,
      ended: 0,
      apart: 0,
      lost: 0,
      then: 0,
      changed: 0,
      closed: 0,
      by: 0,
    };
    for (let seed = 1; seed <= 12; seed++) {
      const [random, other] = [mulberry32(seed), mulberry32(seed + 1_000)];
      const below = (n: number): number => Math.floor(random() * n);
      const pick = <T>(all: readonly T[]): T => all[below(all.length)] as T;
      const logs = [await opened('ana'), await opened('bo'), await opened('cy')];
      const between = memoryRemote();
      /** For each device, some points it was at, and what each entity's latest was when it was there. */
      const points: { at: string | null; was: Map<string, string> }[][] = [[], [], []];
      const made: { id: string; entity: string; concept: string; who: number }[] = [];
      const asks: { id: string; target: string }[] = [];
      for (let stamp = 1; stamp <= 60; stamp++) {
        const who = below(3);
        const log = logs[who] as SealedLog;
        const own = made.filter((x) => x.who === who).map((x) => x.id);
        const what = below(12);
        const draft = (of: Partial<Draft>): Draft => ({
          ...{ concept: pick(CONCEPTS), stamp: stamp + below(9), entity: pick(ENTITIES) },
          ...{ refs: [], body: { stamp } },
          ...of,
        });
        if (what < 5) {
          // Mostly in place of some of the same entity, and now and then of any other.
          const d = draft({});
          const near = made.filter((x) => x.entity === d.entity || below(8) === 0);
          const old = near.length > 0 ? Array.from({ length: below(3) }, () => pick(near).id) : [];
          const refs = [...new Set(old)].map((target) => ({ role: 'supersedes', target }));
          const [id = ''] = await log.append([{ ...d, refs }]);
          made.push({ id, entity: d.entity, concept: d.concept, who });
        } else if (what === 5 && made.length > 0) {
          const { id: target, entity } = pick(made);
          const refs = [{ role: 'asks', target: below(4) === 0 ? '*' : target }];
          const [id = ''] = await log.append([draft({ concept: 'request@1', entity, refs })]);
          asks.push({ id, target });
        } else if (what === 6 && asks.length > 0) {
          // Mostly what was asked for, and now and then another record than that.
          const ask = pick(asks);
          const old = made.find((x) => x.id === ask.target && below(5) > 0) ?? pick(made);
          const refs = [
            { role: 'retracts', target: old.id },
            { role: 'answers', target: ask.id },
          ];
          await log.append([draft({ concept: old.concept, entity: old.entity, refs })]);
        } else if (what === 7 && own.length > 0) await log.redact([pick(own)], { stamp });
        else if (what === 8)
          await (logs[below(3)] as SealedLog).accept(await log.keys(own.filter(() => below(2))));
        else if (what === 9) await log.cut(pick(CONCEPTS));
        else if (what === 10) await log.push(between);
        else await log.pull(between);
        for (const [n, one] of logs.entries()) {
          // Some are asked for after every step, and the others after several.
          const concept = pick(CONCEPTS);
          for (const entity of below(3) === 0 ? ENTITIES : ['a']) {
            const now = await newestOf(one).of(concept, entity);
            const { value, redacted, moved } = await heads(one, { concept, entity });
            expect(now).toEqual({ value, redacted, moved });
            const all = await one.scan({ concepts: [concept], entities: [entity] });
            if (value.length > 1) seen.apart++;
            if (value.length < all.length) seen.replaced++;
            if (all.some((r) => r.refs.some((x) => x.role === 'retracts'))) seen.ended++;
            if (redacted.length > 0) seen.lost++;
          }
          {
            const asOf = Math.floor(other() * (stamp + 9));
            const entity = ENTITIES[Math.floor(other() * 4)] as string;
            const { value, redacted, moved } = await heads(one, { concept, entity, asOf });
            expect(await newestOf(one).stamped(concept, entity, asOf)).toEqual({
              value,
              redacted,
              moved,
            });
            if (idsIn({ value }) !== idsIn(await heads(one, { concept, entity }))) seen.by++;
          }
          const mine = points[n] as (typeof points)[number];
          if (below(4) === 0) {
            const was = new Map<string, string>();
            for (const x of CONCEPTS)
              for (const entity of ENTITIES)
                was.set(`${x} ${entity}`, idsIn(await heads(one, { concept: x, entity })));
            mine.push({ at: await one.point(), was });
          }
          if (mine.length === 0 || below(3) > 0) continue;
          const { at, was } = pick(mine);
          const entity = pick(ENTITIES);
          const { value, redacted, moved } = await heads(await one.asOf(at), { concept, entity });
          expect(await newestOf(one).asOf(concept, entity, at)).toEqual({ value, redacted, moved });
          if (idsIn({ value }) !== idsIn(await heads(one, { concept, entity }))) seen.then++;
          // Whoever is not named has the latest of then, unless a record that cannot be read here says otherwise.
          const since = await newestOf(one).since(concept, at);
          expect(since.point).toBe(await one.point());
          for (const entity of ENTITIES) {
            const now = await heads(one, { concept, entity });
            const named = since.entities.get(entity);
            if (named) expect(named).toEqual(now.value);
            if (named) seen.changed++;
            const before = was.get(`${concept} ${entity}`) as string;
            if (named || before === idsIn(now)) continue;
            const gone = before.split(' ').filter((id) => !idsIn(now).includes(id));
            expect(since.closed).toEqual(expect.arrayContaining(gone));
            seen.closed++;
          }
        }
      }
    }
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(30);
  }, 60_000);

  it('are found again without a look at the versions before', async () => {
    const log = await opened('ana');
    const visit = (stamp: number, old: string[]): Draft => ({
      ...{ concept: 'visit@1', stamp, entity: 'a', body: { stamp } },
      refs: old.map((target) => ({ role: 'supersedes', target })),
    });
    let last: string[] = [];
    for (let stamp = 1; stamp <= 40; stamp++) last = await log.append([visit(stamp, last)]);
    const newest = newestOf(log);
    expect((await newest.of('visit@1', 'a')).value.map((r) => r.stamp)).toEqual([40]);
    last = await log.append([visit(41, last)]);
    const [scan, parts] = [vi.spyOn(log, 'scan'), vi.spyOn(log, 'parts')];
    expect((await newest.of('visit@1', 'a')).value.map((r) => r.stamp)).toEqual([41]);
    expect((await newest.of('visit@1', 'a')).value.map((r) => r.stamp)).toEqual([41]);
    expect(parts).not.toHaveBeenCalled();
    for (const [asked] of scan.mock.calls) expect(asked.entities).toBeUndefined();
    const ids = scan.mock.calls.flatMap(([asked]) => [
      ...(asked.ids ?? []),
      ...(asked.targets ?? []),
    ]);
    expect(new Set(ids).size).toBeLessThan(3);
  });

  it('change once the request for a deletion is there, whichever came first', async () => {
    const [here, there, sent] = [await opened('ana'), await opened('bo'), memoryRemote()];
    const draft = (concept: string, stamp: number, refs: Draft['refs']): Draft => ({
      ...{ concept, stamp, entity: 'a', refs, body: { stamp } },
    });
    const [note = ''] = await here.append([draft('visit@1', 1, [])]);
    const [request = ''] = await there.append([
      draft('request@1', 2, [{ role: 'asks', target: note }]),
    ]);
    await there.push(sent);
    const newest = newestOf(here);
    const first = await newest.since('visit@1', null);
    expect([...first.entities]).toMatchObject([['a', [{ id: note }]]]);
    await here.append([
      draft('visit@1', 3, [
        { role: 'retracts', target: note },
        { role: 'answers', target: request },
      ]),
    ]);
    const second = await newest.since('visit@1', first.point);
    expect([...second.entities]).toMatchObject([['a', [{ id: note }]]]);
    // It is of another concept, and cannot be read here.
    await here.pull(sent);
    const third = await newest.since('visit@1', second.point);
    expect([...third.entities]).toEqual([['a', []]]);
    expect((await newest.asOf('visit@1', 'a', second.point)).value).toMatchObject([{ id: note }]);
    expect((await newest.since('visit@1', third.point)).entities.size).toBe(0);
  });

  it('go with the key, so that nobody finds who a redacted record was about', async () => {
    const log = await opened('ana');
    const [id = ''] = await log.append([
      { concept: 'visit@1', stamp: 1, entity: 'somebody', refs: [], body: {} },
    ]);
    const newest = newestOf(log);
    await newest.of('visit@1', 'somebody');
    const names = (): string => JSON.stringify([...newest['kept']['map'].keys()]);
    expect(names()).toContain('somebody');
    await log.redact([id], { stamp: 2 });
    expect(names()).not.toContain('somebody');
  });
});
