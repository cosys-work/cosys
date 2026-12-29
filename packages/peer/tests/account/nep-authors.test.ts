import { describe, expect, it } from 'vitest';

import { bytesToHex } from '../../src/deps.ts';
import { identityFromSeed } from '../../src/identity.ts';
import { signInstallRow, verifyInstallRow } from '../../src/account/installs.ts';
import {
  foldNepAuthors,
  nepCutoff,
  nepRowStanding,
  signNepAuthorRow,
  verifyNepAuthorRow,
  type NepAuthorRow,
} from '../../src/account/nep-authors.ts';

/**
 * Her account's nep authors (ADR-37 §12 T1 as corrected; PLAN M61-10): a join per device's nep
 * author, a retire with a cutoff per log, and a fold that is the same in any order.
 */
const account = identityFromSeed('patients-phone', new Uint8Array(32).fill(21));
const stranger = identityFromSeed('someone-else', new Uint8Array(32).fill(22));
const KEY = bytesToHex(account.publicKey);
const PHONE = 'a1'.repeat(32);
const TABLET = 'b2'.repeat(32);

const join = (author: string, id: string, by = account) =>
  signNepAuthorRow(by.secretKey, {
    id,
    kind: 'join',
    deviceId: `device-${author.slice(0, 2)}`,
    author,
    at: '2026-12-18T09:00:00+05:45',
    cutoffs: [],
  });
const retire = (author: string, id: string, cutoffs: { log: number; seq: number }[]) =>
  signNepAuthorRow(account.secretKey, {
    id,
    kind: 'retire',
    deviceId: `device-${author.slice(0, 2)}`,
    author,
    at: '2026-12-18T10:00:00+05:45',
    cutoffs,
  });

/** A seeded shuffle, so a failure names its order. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe('a nep author row', () => {
  it('verifies under her account key, and not edited after signing', () => {
    const row = retire(PHONE, '01KCNB000000000000000000R1', [{ log: 0, seq: 4 }]);
    expect(verifyNepAuthorRow(row, KEY)).toBe(true);
    expect(verifyNepAuthorRow({ ...row, cutoffs: [{ log: 0, seq: 9 }] }, KEY)).toBe(false);
    expect(verifyNepAuthorRow({ ...row, author: TABLET }, KEY)).toBe(false);
  });

  it("is not someone else's, and cannot pass for an install row", () => {
    const theirs = join(PHONE, '01KCNB000000000000000000J9', stranger);
    expect(verifyNepAuthorRow(theirs, KEY)).toBe(false);
    const install = signInstallRow(account.secretKey, {
      id: 'x1',
      kind: 'join',
      deviceId: 'device-a1',
      installKey: PHONE,
      at: '2026-12-18T09:00:00+05:45',
    });
    expect(
      verifyNepAuthorRow(
        { ...install, author: PHONE, cutoffs: [] } as unknown as NepAuthorRow,
        KEY,
      ),
    ).toBe(false);
    const mine = join(PHONE, 'x1');
    expect(verifyInstallRow({ ...mine, installKey: PHONE } as never, KEY)).toBe(false);
  });

  it('refuses a join with a cutoff, a repeated log and a negative sequence', () => {
    expect(() =>
      signNepAuthorRow(account.secretKey, {
        id: 'j',
        kind: 'join',
        deviceId: 'd',
        author: PHONE,
        at: 'now',
        cutoffs: [{ log: 0, seq: 1 }],
      }),
    ).toThrow();
    expect(() =>
      retire(PHONE, 'r', [
        { log: 0, seq: 1 },
        { log: 0, seq: 2 },
      ]),
    ).toThrow();
    expect(() => retire(PHONE, 'r', [{ log: 0, seq: -1 }])).toThrow();
  });
});

describe("the account's nep authors", () => {
  it('lands a joined author, lets an unknown one wait, and refuses above a cutoff', () => {
    const authors = foldNepAuthors(
      [join(PHONE, 'j1'), retire(PHONE, 'r1', [{ log: 0, seq: 4 }])],
      KEY,
    );
    expect(nepRowStanding(authors, { author: PHONE, log: 0, seq: 4 })).toBe('land');
    expect(nepRowStanding(authors, { author: PHONE, log: 0, seq: 5 })).toBe('refuse');
    // A log the retire does not name has none accepted.
    expect(nepRowStanding(authors, { author: PHONE, log: 1, seq: 0 })).toBe('refuse');
    expect(nepRowStanding(authors, { author: TABLET, log: 0, seq: 0 })).toBe('wait');
  });

  it('folds two retires by the minimum per log, and a later join does not undo them', () => {
    const authors = foldNepAuthors(
      [
        retire(PHONE, 'r1', [
          { log: 0, seq: 9 },
          { log: 1, seq: 3 },
        ]),
        retire(PHONE, 'r2', [{ log: 0, seq: 6 }]),
        join(PHONE, 'j1'),
      ],
      KEY,
    );
    const phone = authors.get(PHONE)!;
    expect(nepCutoff(phone, 0)).toBe(6);
    expect(nepCutoff(phone, 1)).toBe(-1);
  });

  it('decides the same for every order of the same rows, duplicates included', () => {
    const rows: NepAuthorRow[] = [
      join(PHONE, 'j1'),
      join(TABLET, 'j2'),
      retire(PHONE, 'r1', [
        { log: 0, seq: 7 },
        { log: 2, seq: 1 },
      ]),
      retire(PHONE, 'r2', [
        { log: 0, seq: 3 },
        { log: 2, seq: 5 },
      ]),
      retire(TABLET, 'r3', [{ log: 1, seq: 2 }]),
      join(PHONE, 'j1'),
    ];
    const probes = [PHONE, TABLET, 'c3'.repeat(32)].flatMap((author) =>
      [0, 1, 2].flatMap((log) => [0, 1, 2, 3, 4, 6, 8].map((seq) => ({ author, log, seq }))),
    );
    const decide = (order: readonly NepAuthorRow[]) => {
      const authors = foldNepAuthors(order, KEY);
      return probes.map((probe) => nepRowStanding(authors, probe));
    };
    const expected = decide(rows);
    for (let seed = 1; seed <= 200; seed += 1)
      expect(decide(shuffled(rows, seed))).toEqual(expected);
    // And a reversed order, the case of two receivers given the rows in opposite orders.
    expect(decide([...rows].reverse())).toEqual(expected);
  });
});
