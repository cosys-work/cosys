import { describe, expect, it } from 'vitest';

import { bytesToHex, ed25519 } from '../../src/deps.ts';
import { signRosterRow, verifyRosterRow } from '../../src/group/roster.ts';
import { pairingConfirmation } from '../../src/pairing.ts';
import { actsForAccount, foldInstalls, signInstallRow, verifyInstallRow, type InstallRow } from '../../src/account/installs.ts';
import {
  createLinkNonce,
  decodeLinkMessage,
  encodeLinkMessage,
  linkCommitment,
  linkConfirmation,
  opensLinkCommitment,
} from '../../src/account/link.ts';

/** One account on her phone, and the second app she links to it (PLAN M48-2; ADR-34 §4). */
const accountSeed = new Uint8Array(32).fill(3);
const account = bytesToHex(ed25519.getPublicKey(accountSeed));
const installKey = bytesToHex(ed25519.getPublicKey(new Uint8Array(32).fill(8)));
const firstKey = bytesToHex(ed25519.getPublicKey(new Uint8Array(32).fill(9)));

const join = (id: string, deviceId: string, key: string, at: string) =>
  signInstallRow(accountSeed, { id, kind: 'join', deviceId, installKey: key, at });
const retire = (id: string, deviceId: string, key: string, at: string) =>
  signInstallRow(accountSeed, { id, kind: 'retire', deviceId, installKey: key, at });

describe('the account’s installs', () => {
  const rows: InstallRow[] = [
    join('01K9A0000000000000000000A1', 'tapp-phone', firstKey, '2026-11-08T08:00:00.000+05:45'),
    join('01K9A0000000000000000000A2', 'second-app', installKey, '2026-11-08T09:00:00.000+05:45'),
  ];

  it('lists each install the account key joined, and acts for it until it is retired', () => {
    expect(foldInstalls(rows, account).map((install) => install.deviceId)).toEqual(['tapp-phone', 'second-app']);
    expect(actsForAccount(rows, account, installKey)).toBe(true);
    const retired = [...rows, retire('01K9A0000000000000000000A3', 'second-app', installKey, '2026-11-08T10:00:00.000+05:45')];
    expect(actsForAccount(retired, account, installKey)).toBe(false);
    // Retiring one install leaves the other acting for her.
    expect(actsForAccount(retired, account, firstKey)).toBe(true);
  });

  it('folds the same in any order, and a retire is final whatever join comes after', () => {
    const end = retire('01K9A0000000000000000000A3', 'second-app', installKey, '2026-11-08T10:00:00.000+05:45');
    const replayed = join('01K9A0000000000000000000A4', 'second-app', installKey, '2026-11-08T11:00:00.000+05:45');
    const one = foldInstalls([...rows, end, replayed], account);
    const other = foldInstalls([replayed, end, ...rows].reverse(), account);
    expect(other).toEqual(one);
    expect(actsForAccount([replayed, end, ...rows], account, installKey)).toBe(false);
  });

  it('accepts only rows the account key signed, and never a clinic roster row as an install', () => {
    const other = new Uint8Array(32).fill(4);
    const forged = signInstallRow(other, { id: '01K9A0000000000000000000A5', kind: 'join', deviceId: 'thief', installKey: firstKey, at: '2026-11-08T12:00:00.000+05:45' });
    expect(verifyInstallRow(forged, account)).toBe(false);
    expect(foldInstalls([forged], account)).toEqual([]);

    // The same fields signed as a clinic's computer, by the same key: not an install, and the
    // install row is not a computer either.
    const desk = signRosterRow(accountSeed, { id: '01K9A0000000000000000000A6', kind: 'join', deviceId: 'second-app', endpointId: installKey, at: '2026-11-08T09:00:00.000+05:45', by: null });
    const asInstall: InstallRow = { id: desk.id, kind: 'join', deviceId: desk.deviceId, installKey: desk.endpointId, at: desk.at, accountKey: desk.clinicKey, signature: desk.signature };
    expect(verifyInstallRow(asInstall, account)).toBe(false);
    const install = rows[1]!;
    expect(verifyRosterRow({ id: install.id, kind: install.kind, deviceId: install.deviceId, endpointId: install.installKey, at: install.at, by: null, clinicKey: install.accountKey, signature: install.signature }, account)).toBe(false);
  });
});

describe('linking a second app on her phone', () => {
  it('shows the same code on both apps once the offer’s nonce is revealed, and grants the install', () => {
    const accountNonce = createLinkNonce();
    const installNonce = createLinkNonce();
    // 1. The first app's offer.
    const offer = decodeLinkMessage(encodeLinkMessage({ step: 'offer', account, commitment: linkCommitment(account, accountNonce) }));
    expect(offer?.step).toBe('offer');
    // 2. The second app's answer, with its own key and nonce.
    const answer = decodeLinkMessage(encodeLinkMessage({ step: 'answer', account, install: installKey, deviceId: 'second-app', nonce: installNonce }));
    expect(answer).toMatchObject({ step: 'answer', install: installKey, deviceId: 'second-app' });
    // 3. The reveal, which the second app checks against the offer before showing anything.
    const reveal = decodeLinkMessage(encodeLinkMessage({ step: 'reveal', account, install: installKey, nonce: accountNonce }));
    expect(reveal?.step === 'reveal' && offer?.step === 'offer' && opensLinkCommitment(account, offer.commitment, reveal.nonce)).toBe(true);

    const onFirst = linkConfirmation({ account, install: installKey, accountNonce, installNonce });
    const onSecond = linkConfirmation({ account, install: installKey, accountNonce, installNonce });
    expect(onSecond).toEqual(onFirst);

    // She said they match on both: the first app signs the join, and the grant carries it.
    const grant = decodeLinkMessage(encodeLinkMessage({ step: 'grant', join: join('01K9A0000000000000000000B1', 'second-app', installKey, '2026-11-08T09:00:00.000+05:45') }));
    expect(grant?.step === 'grant' && verifyInstallRow(grant.join, account)).toBe(true);
  });

  it('refuses a reveal that does not open the offer, and a code is never a pairing’s', () => {
    const accountNonce = createLinkNonce();
    const installNonce = createLinkNonce();
    expect(opensLinkCommitment(account, linkCommitment(account, accountNonce), createLinkNonce())).toBe(false);
    expect(linkConfirmation({ account, install: installKey, accountNonce, installNonce })).not.toEqual(
      pairingConfirmation({ inviter: account, joiner: installKey, inviterNonce: accountNonce, joinerNonce: installNonce }),
    );
    expect(() => linkConfirmation({ account, install: account, accountNonce, installNonce })).toThrow();
  });

  it('reads only link strings, and only well-formed ones', () => {
    expect(decodeLinkMessage('tapp://pair/1/AAAA')).toBeNull();
    expect(decodeLinkMessage('tapp://link/1/!!')).toBeNull();
    expect(decodeLinkMessage(encodeLinkMessage({ step: 'offer', account, commitment: 'nothex' } as never))).toBeNull();
  });
});
