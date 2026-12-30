import { readFileSync, writeFileSync } from 'node:fs';

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  agentAssertion,
  revokingAssertion,
  signAssertion,
  vettedAssertion,
  verifyAssertion,
} from '../src/assertions.ts';
import { mayAct, type Act, type ActContext } from '../src/authority.ts';
import { bytesToHex, ed25519 } from '../src/deps.ts';

/** Who may do an act, checked by whoever receives it (ADR-49 §4, §5). */

const seedOf = (n: number) => new Uint8Array(32).fill(n);
const keyOf = (n: number) => bytesToHex(ed25519.getPublicKey(seedOf(n)));
const [VENUE, ANA, BINA, BOT, OTHER_VENUE] = [1, 2, 3, 4, 5];
const T0 = '2026-12-30T10:00:00Z';
const T1 = '2026-12-30T11:00:00Z';
const T2 = '2026-12-31T10:00:00Z';
const AT = Date.parse('2026-12-30T12:00:00Z');
const id = (n: number) => `01KDQ0000000000000000000${n.toString().padStart(2, '0')}`;
const sign = (n: number, assertion: Parameters<typeof signAssertion>[1], by: number) =>
  signAssertion({ id: id(n), deviceId: `device-${by}`, occurredAt: T0, recordedAt: T0 }, assertion, seedOf(by));

const vetAna = sign(1, vettedAssertion({ subject: keyOf(ANA), validFrom: T0 }), VENUE);
const vetBina = sign(2, vettedAssertion({ subject: keyOf(BINA), validFrom: T0 }), VENUE);
const botForAna = sign(
  3,
  agentAssertion({ agent: keyOf(BOT), areas: ['draft'], validFrom: T0, validUntil: T2 }),
  ANA,
);
const base: ActContext = {
  assertions: [vetAna, vetBina, botForAna],
  directory: [keyOf(VENUE)],
  holdsRole: (key) => key === keyOf(ANA),
  at: AT,
};
const vote = (key: number, more: Partial<Act> = {}): Act => ({
  key: keyOf(key),
  reserved: true,
  area: 'review',
  ...more,
});
const draft = (key: number, more: Partial<Act> = {}): Act => ({
  key: keyOf(key),
  reserved: false,
  area: 'draft',
  ...more,
});
const asBot = { grant: botForAna.id };

describe('a person', () => {
  it('needs a vetting the receiver believes, and the role', () => {
    expect(mayAct(vote(ANA), base)).toEqual({ as: 'person' });
    expect(mayAct(vote(BINA), base)).toEqual({ refused: 'no_role' });
    expect(mayAct(vote(ANA), { ...base, directory: [keyOf(OTHER_VENUE)] })).toEqual({
      refused: 'not_vetted',
    });
  });

  it('is never whoever nobody called an agent', () => {
    expect(mayAct(vote(BOT), { ...base, assertions: [vetAna] })).toEqual({ refused: 'not_vetted' });
    expect(
      mayAct(vote(BOT), { ...base, assertions: [vetAna], holdsRole: () => true }),
    ).toEqual({ refused: 'not_vetted' });
  });

  it('is not silenced by someone calling them an agent', () => {
    const slander = sign(
      4,
      agentAssertion({ agent: keyOf(ANA), areas: ['draft'], validFrom: T0, validUntil: T2 }),
      BINA,
    );
    const held = { ...base, assertions: [...base.assertions, slander] };
    expect(mayAct(vote(ANA), held)).toEqual({ as: 'person' });
    expect(mayAct(vote(ANA, { grant: slander.id }), held)).toEqual({ as: 'person' });
  });
});

describe('an agent', () => {
  it('acts in the areas of its grant, for the pseudonym that signed it', () => {
    expect(mayAct(draft(BOT, asBot), base)).toEqual({
      as: 'agent',
      for: keyOf(ANA),
      grant: botForAna.id,
    });
    expect(mayAct(draft(BOT, { ...asBot, area: 'review' }), base)).toEqual({ refused: 'area' });
  });

  it('never does a reserved act, whatever its grant covers', () => {
    const all = sign(
      5,
      agentAssertion({ agent: keyOf(BOT), areas: ['draft', 'review'], validFrom: T0, validUntil: T2 }),
      ANA,
    );
    expect(
      mayAct(vote(BOT, { grant: all.id }), { ...base, assertions: [vetAna, all] }),
    ).toEqual({ refused: 'reserved' });
  });

  it('names its grant, and the grant is about it', () => {
    expect(mayAct(draft(BOT), base)).toEqual({ refused: 'not_vetted' });
    expect(mayAct(draft(BOT, { grant: vetAna.id }), base)).toEqual({ refused: 'no_grant' });
    expect(mayAct(draft(OTHER_VENUE, asBot), base)).toEqual({ refused: 'no_grant' });
  });

  it('may do no more than its signer, and grants nothing itself', () => {
    expect(mayAct(draft(BOT, asBot), { ...base, holdsRole: () => false })).toEqual({
      refused: 'signer_may_not',
    });
    expect(mayAct(draft(BOT, asBot), { ...base, assertions: [botForAna] })).toEqual({
      refused: 'signer_may_not',
    });
    const second = sign(
      6,
      agentAssertion({ agent: keyOf(OTHER_VENUE), areas: ['draft'], validFrom: T0, validUntil: T2 }),
      BOT,
    );
    expect(
      mayAct(draft(OTHER_VENUE, { grant: second.id }), {
        ...base,
        assertions: [...base.assertions, second],
        holdsRole: () => true,
      }),
    ).toEqual({ refused: 'signer_may_not' });
  });
});

describe('an end', () => {
  const ends = (n: number, by: number, validFrom = T1) =>
    sign(7, revokingAssertion({ id: id(n), validFrom }), by);
  const withEnd = (row: ReturnType<typeof sign>, at = AT) => ({
    ...base,
    at,
    assertions: [...base.assertions, row],
  });

  it('comes from the key that signed what it ends, and from no other', () => {
    expect(mayAct(draft(BOT, asBot), withEnd(ends(3, ANA)))).toEqual({ refused: 'no_grant' });
    expect(mayAct(draft(BOT, asBot), withEnd(ends(3, BINA)))).toMatchObject({ as: 'agent' });
    expect(mayAct(vote(ANA), withEnd(ends(1, VENUE)))).toEqual({ refused: 'not_vetted' });
    expect(mayAct(vote(ANA), withEnd(ends(1, BINA)))).toEqual({ as: 'person' });
  });

  it('ends a pseudonym’s agents with its vetting', () => {
    expect(mayAct(draft(BOT, asBot), withEnd(ends(1, VENUE)))).toEqual({
      refused: 'signer_may_not',
    });
  });

  it('counts from its own time, so an earlier cut is judged as it was', () => {
    expect(mayAct(vote(ANA), withEnd(ends(1, VENUE), Date.parse(T0)))).toEqual({ as: 'person' });
  });

  it('is the grant’s date when nobody ends it sooner', () => {
    expect(mayAct(draft(BOT, asBot), { ...base, at: Date.parse(T2) + 1 })).toEqual({
      refused: 'no_grant',
    });
    expect(mayAct(draft(BOT, asBot), { ...base, at: Date.parse(T0) - 1 })).toEqual({
      refused: 'no_grant',
    });
  });
});

describe('the answer', () => {
  it('is the same in any order, with copies, and with rows that prove nothing', () => {
    const forged = { ...vetBina, id: id(9) };
    const rows = [
      vetAna,
      vetBina,
      botForAna,
      forged,
      sign(7, revokingAssertion({ id: id(3), validFrom: T1 }), BINA),
    ];
    fc.assert(
      fc.property(
        fc.shuffledSubarray([...rows, ...rows], { minLength: rows.length * 2 }),
        (assertions) => {
          const held = { ...base, assertions };
          expect(mayAct(vote(ANA), held)).toEqual({ as: 'person' });
          expect(mayAct(draft(BOT, asBot), held)).toMatchObject({ as: 'agent' });
          expect(mayAct(vote(BOT, asBot), held)).toEqual({ refused: 'reserved' });
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe('the shape of an agent’s grant', () => {
  const good = agentAssertion({ agent: keyOf(BOT), areas: ['draft'], validFrom: T0, validUntil: T2 });
  const signs = (assertion: object) => () => sign(8, assertion as never, ANA);

  it('has an end date, areas named once each, and the agent’s key alone', () => {
    expect(signs(good)).not.toThrow();
    const { validUntil: _end, ...endless } = good;
    const { areas: _areas, ...wide } = good;
    for (const bad of [
      endless,
      wide,
      { ...good, areas: [] },
      { ...good, areas: ['draft', 'draft'] },
      { ...good, areas: ['Draft it all'] },
      { ...good, refs: [...good.refs, { role: 'holder', to: keyOf(BINA), kind: 'key' }] },
      { ...good, evidence: [{ role: 'reads', to: id(1), kind: 'entry' }] },
      { ...vettedAssertion({ subject: keyOf(ANA), validFrom: T0 }), areas: ['draft'] },
    ])
      expect(signs(bad)).toThrow();
  });

  it('is never about its own signer', () => {
    const self = sign(8, { ...good, refs: [{ role: 'subject', to: keyOf(ANA), kind: 'key' }] }, ANA);
    expect(verifyAssertion(self, { receiver: '', clinics: [], now: AT })).toEqual({
      refused: 'self_signed',
    });
  });
});

/** The same rows and answers for another implementation, such as a Rust kernel. */
describe('the vectors', () => {
  const FILE = new URL('../src/agent-grant-vectors-v1.json', import.meta.url);
  const revoked = sign(7, revokingAssertion({ id: id(3), validFrom: T1 }), ANA);
  const build = () => {
    const cases = [
      { name: 'a vetted reviewer votes', act: vote(ANA), rows: [vetAna], role: [keyOf(ANA)] },
      { name: 'a vetted key without the role', act: vote(BINA), rows: [vetBina], role: [] },
      { name: 'a key nobody vetted', act: vote(BOT), rows: [vetAna], role: [keyOf(BOT)] },
      { name: 'an agent drafts', act: draft(BOT, asBot), rows: [vetAna, botForAna], role: [keyOf(ANA)] },
      { name: 'an agent votes', act: vote(BOT, asBot), rows: [vetAna, botForAna], role: [keyOf(ANA)] },
      {
        name: 'an agent outside its areas',
        act: draft(BOT, { ...asBot, area: 'review' }),
        rows: [vetAna, botForAna],
        role: [keyOf(ANA)],
      },
      { name: 'its signer was never vetted', act: draft(BOT, asBot), rows: [botForAna], role: [keyOf(ANA)] },
      {
        name: 'a grant taken back',
        act: draft(BOT, asBot),
        rows: [vetAna, botForAna, revoked],
        role: [keyOf(ANA)],
      },
    ];
    return {
      about: 'mayAct (ADR-49 §5): the assertions held, who holds the role, the act, and the answer.',
      directory: base.directory,
      at: AT,
      cases: cases.map(({ name, act, rows, role }) => ({
        name,
        act,
        role,
        assertions: rows.map(({ id: rowId, kind, deviceId, occurredAt, payload }) => ({
          id: rowId,
          kind,
          deviceId,
          occurredAt,
          payload,
        })),
        answer: mayAct(act, { ...base, assertions: rows, holdsRole: (key) => role.includes(key) }),
      })),
    };
  };

  it('are what this code gives', () => {
    const text = `${JSON.stringify(build(), null, 2)}\n`;
    if (process.env.WRITE_VECTORS === '1') writeFileSync(FILE, text);
    expect(JSON.parse(readFileSync(FILE, 'utf8'))).toEqual(JSON.parse(text));
  });
});
