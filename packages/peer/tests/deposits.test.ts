import { describe, expect, it } from 'vitest';

import { makeEntries } from './fixtures.ts';
import { DEPOSIT_ANSWER_WINDOW_DAYS, depositAllowlist } from '../src/deposits.ts';
import { bytesToHex } from '../src/deps.ts';
import { createErasureRequest, honourErasure } from '../src/erasure.ts';
import { createGrant } from '../src/grants.ts';
import { identityFromSeed } from '../src/identity.ts';
import { createRevocation } from '../src/revocation.ts';
import { createMemoryStore } from '../src/store.ts';

/**
 * Who stays on the published `deposits` list after a share ends (ADR-16, the allowlist's
 * lifecycle; founder, 2026-09-24): until the peer's erasure answer arrives, or the window
 * closes, and not a moment longer; and never narrowed on a held account.
 */
const patient = identityFromSeed('device-patient', new Uint8Array(32).fill(1));
const daughter = identityFromSeed('device-daughter', new Uint8Array(32).fill(2));
const son = identityFromSeed('device-son', new Uint8Array(32).fill(3));
const daughterKey = bytesToHex(daughter.publicKey);
const sonKey = bytesToHex(son.publicKey);
const paired = [daughterKey, sonKey];

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 8, 1);
const everything = { deviceIds: [patient.deviceId] };

const grant = (peer: string, at = T0) =>
  createGrant(patient, { peer, view: 'full', attachments: true }, at);
const end = (peer: string, mode: 'stop_sending' | 'stop_and_remove', at: number) =>
  createRevocation(patient, { mode, peer, scope: everything }, at);
const ask = (peer: string, at: number) =>
  createErasureRequest(patient, { peer, scope: everything }, at);

const allowed = (rows: Parameters<typeof depositAllowlist>[0], now: number, authorsOwn = true) =>
  depositAllowlist(rows, paired, { authorsOwn, now });

describe('the deposit allowlist', () => {
  it('keeps every peer with a live share, and one paired before its grant was written', () => {
    expect(allowed([grant(daughterKey)], T0 + DAY)).toEqual(paired);
  });

  it('drops a peer at the next run after stop_sending, which owes nothing back', () => {
    const rows = [grant(daughterKey), grant(sonKey), end(sonKey, 'stop_sending', T0 + DAY)];
    expect(allowed(rows, T0 + DAY + 1)).toEqual([daughterKey]);
  });

  it('keeps a peer asked to remove what it holds until its receipt arrives', async () => {
    const request = ask(sonKey, T0 + DAY);
    const rows = [grant(sonKey), end(sonKey, 'stop_and_remove', T0 + DAY), request];
    // Waiting: the receipt comes back through this mailbox, so the door stays open for it.
    expect(allowed(rows, T0 + 5 * DAY)).toContain(sonKey);
    // Overdue by ADR-17 §6's seven days, and still inside the window: still open.
    expect(allowed(rows, T0 + 10 * DAY)).toContain(sonKey);

    const store = createMemoryStore(makeEntries({ deviceId: patient.deviceId, count: 3 }));
    const receipt = await honourErasure(store, request, son, {
      holder: 'install',
      software: 'tapp/test',
    });
    // Answered: off at the first run after the receipt landed.
    expect(allowed([...rows, receipt], T0 + 5 * DAY)).not.toContain(sonKey);
  });

  it('drops the peer anyway when no answer comes inside the window', () => {
    const rows = [grant(sonKey), end(sonKey, 'stop_and_remove', T0), ask(sonKey, T0)];
    expect(allowed(rows, T0 + DEPOSIT_ANSWER_WINDOW_DAYS * DAY)).toContain(sonKey);
    expect(allowed(rows, T0 + DEPOSIT_ANSWER_WINDOW_DAYS * DAY + 1)).not.toContain(sonKey);
  });

  it('reopens for an erasure asked long after the share ended, and only for its answer', () => {
    // ADR-17 §3's second case: "I ended that share last year and now I want it gone."
    const ended = [grant(sonKey), end(sonKey, 'stop_sending', T0)];
    expect(allowed(ended, T0 + 200 * DAY)).not.toContain(sonKey);
    const later = [...ended, ask(sonKey, T0 + 200 * DAY)];
    expect(allowed(later, T0 + 201 * DAY)).toContain(sonKey);
  });

  it('keeps a peer whose ended share was granted again', () => {
    const rows = [
      grant(sonKey),
      end(sonKey, 'stop_sending', T0 + DAY),
      grant(sonKey, T0 + 2 * DAY),
    ];
    expect(allowed(rows, T0 + 3 * DAY)).toContain(sonKey);
  });

  it('never narrows on a held account, whose one peer may ask for an erasure at any time', () => {
    const rows = [grant(sonKey), end(sonKey, 'stop_sending', T0)];
    expect(allowed(rows, T0 + 400 * DAY, false)).toEqual(paired);
  });
});
