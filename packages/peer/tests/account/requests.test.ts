import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../../src/deps.ts';
import { signInstallRow, type InstallRow } from '../../src/account/installs.ts';
import {
  decideRequest,
  isRequestAnswer,
  signAccountRequest,
  verifyAccountRequest,
  type AccountRequest,
} from '../../src/account/requests.ts';

/**
 * A linked app's requests for the account's acts (ADR-34 §7, call C3; PLAN M54-5). Invented keys.
 */
const accountSeed = new Uint8Array(32).fill(3);
const account = bytesToHex(ed25519.getPublicKey(accountSeed));
const careSeed = new Uint8Array(32).fill(8);
const careKey = bytesToHex(ed25519.getPublicKey(careSeed));
const otherSeed = new Uint8Array(32).fill(9);

const joined: InstallRow = signInstallRow(accountSeed, {
  id: '01KA0000000000000000000001',
  kind: 'join',
  deviceId: 'care-phone',
  installKey: careKey,
  at: '2026-11-20T09:00:00.000+05:45',
});
const retired: InstallRow = signInstallRow(accountSeed, {
  id: '01KA0000000000000000000009',
  kind: 'retire',
  deviceId: 'care-phone',
  installKey: careKey,
  at: '2026-11-20T12:00:00.000+05:45',
});

const ask = (id: string, act: AccountRequest['act'] = 'grant', seed = careSeed): AccountRequest =>
  signAccountRequest(seed, {
    id,
    act,
    payload: JSON.stringify({ peer: 'a'.repeat(64) }),
    at: '2026-11-20T10:00:00.000+05:45',
    deviceId: 'care-phone',
    accountKey: account,
  });

describe('a request for the account’s act', () => {
  it('verifies for the account it names, signed by the install it names', () => {
    const request = ask('01KA0000000000000000000002');
    expect(request.installKey).toBe(careKey);
    expect(verifyAccountRequest(request, account)).toBe(true);
    // Asked of another account, it is not this one's.
    expect(verifyAccountRequest(request, careKey)).toBe(false);
  });

  it('refuses one edited after it was signed, or claiming another install', () => {
    const request = ask('01KA0000000000000000000002');
    expect(verifyAccountRequest({ ...request, payload: '{"peer":"b"}' }, account)).toBe(false);
    expect(verifyAccountRequest({ ...request, act: 'revoke' }, account)).toBe(false);
    const other = bytesToHex(ed25519.getPublicKey(otherSeed));
    expect(verifyAccountRequest({ ...request, installKey: other }, account)).toBe(false);
    expect(verifyAccountRequest('not a request', account)).toBe(false);
    expect(verifyAccountRequest({ ...request, act: 'pairing' }, account)).toBe(false);
    expect(verifyAccountRequest({ ...request, act: 'pair' }, account)).toBe(false);
  });

  it('is never signed by the account key, which signs its acts itself', () => {
    expect(() =>
      signAccountRequest(accountSeed, {
        id: '01KA0000000000000000000002',
        act: 'grant',
        payload: '{}',
        at: '2026-11-20T10:00:00.000+05:45',
        deviceId: 'tapp-phone',
        accountKey: account,
      }),
    ).toThrow(RangeError);
  });
});

describe('what the install holding the key decides', () => {
  it('signs for an install on the list, and refuses one retired or never joined', () => {
    const request = ask('01KA0000000000000000000002');
    expect(decideRequest(request, [joined], account)).toEqual({ kind: 'sign' });
    expect(decideRequest(request, [joined, retired], account)).toEqual({ kind: 'refuse', reason: 'retired' });
    expect(decideRequest(request, [], account)).toEqual({ kind: 'refuse', reason: 'not_listed' });
    // A device id that is not the one the list joined under that key is not that install.
    expect(decideRequest({ ...request, deviceId: 'somebody-else' }, [joined], account)).toEqual({
      kind: 'refuse',
      reason: 'not_listed',
    });
  });

  /**
   * **Law: the same requests read to the same decisions in any order, however often they arrive**
   * (the receive rule, ADR-34 §7). Every order of three requests, each sent twice, against the same
   * list, gives each request one decision, and the same one.
   */
  it('decides each request the same in any order and however often it arrives (law)', () => {
    const requests = [
      ask('01KA0000000000000000000002', 'grant'),
      ask('01KA0000000000000000000003', 'erasure_request'),
      ask('01KA0000000000000000000004', 'revoke'),
    ];
    const permutations = (items: readonly AccountRequest[]): AccountRequest[][] =>
      items.length <= 1
        ? [[...items]]
        : items.flatMap((item, at) =>
            permutations([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]),
          );
    for (const list of [[joined], [joined, retired]]) {
      const expected = new Map(requests.map((request) => [request.id, decideRequest(request, list, account)]));
      for (const order of permutations(requests)) {
        const decided = new Map<string, unknown>();
        for (const request of [...order, ...order]) {
          const decision = decideRequest(request, list, account);
          if (decided.has(request.id)) expect(decision).toEqual(decided.get(request.id));
          decided.set(request.id, decision);
        }
        expect(decided).toEqual(expected);
      }
    }
  });
});

describe('an answer', () => {
  it('reads a signed act or a refusal, and nothing else', () => {
    expect(isRequestAnswer({ request: 'r1', outcome: 'signed', act: 'a1', reason: null })).toBe(true);
    expect(isRequestAnswer({ request: 'r1', outcome: 'refused', act: null, reason: 'retired' })).toBe(true);
    expect(isRequestAnswer({ request: 'r1', outcome: 'signed', act: null, reason: null })).toBe(false);
    expect(isRequestAnswer({ request: 'r1', outcome: 'maybe', act: null, reason: null })).toBe(false);
    expect(isRequestAnswer(null)).toBe(false);
  });
});
