import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../../src/deps.ts';
import {
  foldChain,
  recoveryStanding,
  signGuardianList,
  signRecovery,
  signRefusal,
  signVouch,
  verifyGuardianList,
  verifyRecoveryClaim,
  verifyRefusal,
  verifyVouch,
  withVouch,
} from '../../src/account/guardians.ts';
import { signRotation } from '../../src/account/rotation.ts';

/**
 * Her guardians vouch for a new key when the old one is lost. The vectors pin the signed words, so
 * the patient app's phones and desks and any other reader agree on them byte for byte.
 */
const VECTORS = fileURLToPath(new URL('../../src/account/guardians-vectors-v1.json', import.meta.url));
const seed = (n: number) => new Uint8Array(32).fill(n);
const key = (n: number) => bytesToHex(ed25519.getPublicKey(seed(n)));
const LOST = 1;
const NEW = 2;
const GUARDIANS = [3, 4, 5];
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const iso = (days: number) => new Date(T0 + days * 86_400_000).toISOString();

function records() {
  const list = signGuardianList(seed(LOST), {
    id: '01KGUARD000000000000000001',
    guardians: GUARDIANS.map(key),
    threshold: 2,
    waitDays: 7,
    at: iso(0),
  });
  const claim = signRecovery(seed(NEW), { id: '01KRECOV000000000000000001', from: key(LOST), at: iso(10) });
  const recovery = GUARDIANS.slice(0, 2).reduce((held, n) => withVouch(held, signVouch(seed(n), held)), claim);
  const refusal = signRefusal(seed(LOST), recovery, iso(11));
  return { list, recovery, refusal };
}

describe('her guardians and a recovery', () => {
  it('verifies each record, and refuses one changed after signing', () => {
    const { list, recovery, refusal } = records();
    expect(verifyGuardianList(list)).toBe(true);
    expect(verifyRecoveryClaim(recovery)).toBe(true);
    for (const vouch of recovery.vouches) expect(verifyVouch(recovery, vouch)).toBe(true);
    expect(verifyRefusal(refusal)).toBe(true);
    expect(verifyGuardianList({ ...list, threshold: 1 })).toBe(false);
    expect(verifyRecoveryClaim({ ...recovery, from: key(9) })).toBe(false);
    expect(verifyVouch({ ...recovery, to: key(9) }, recovery.vouches[0])).toBe(false);
  });

  it('stands once enough guardians vouched and the wait is over, and a refusal stops it', () => {
    const { list, recovery, refusal } = records();
    expect(recoveryStanding(recovery, [list], [], Date.parse(iso(12))).kind).toBe('waiting');
    expect(recoveryStanding(recovery, [list], [], Date.parse(iso(18))).kind).toBe('stands');
    expect(recoveryStanding(recovery, [list], [refusal], Date.parse(iso(18))).kind).toBe('refused');
    const one = { ...recovery, vouches: recovery.vouches.slice(0, 1) };
    expect(recoveryStanding(one, [list], [], Date.parse(iso(18)))).toEqual({ kind: 'short', vouched: 1, threshold: 2 });
    expect(recoveryStanding(recovery, [], [], Date.parse(iso(18))).kind).toBe('no-guardians');
  });

  it('folds a standing recovery into her chain beside her rotations, and stops at a fork', () => {
    const { list, recovery } = records();
    const now = Date.parse(iso(18));
    expect(foldChain([], [recovery], [list], [], key(LOST), now).keys).toEqual([key(LOST), key(NEW)]);
    const stolen = signRotation(seed(LOST), seed(9), { id: '01KROTAT000000000000000001', at: iso(12) });
    const forked = foldChain([stolen], [recovery], [list], [], key(LOST), now);
    expect(forked.keys).toEqual([key(LOST)]);
    expect(forked.forked).toBe(true);
  });

  it('matches the pinned vectors (UPDATE_VECTORS=1 writes them)', () => {
    const made = { context: { list: 'cosys-account/guardians/v1', recovery: 'cosys-account/recovery/v1', refusal: 'cosys-account/recovery-refusal/v1' }, seeds: { lost: LOST, new: NEW, guardians: GUARDIANS }, ...records() };
    if (process.env.UPDATE_VECTORS === '1') writeFileSync(VECTORS, `${JSON.stringify(made, null, 2)}\n`);
    expect(JSON.parse(readFileSync(VECTORS, 'utf8'))).toEqual(made);
  });
});
