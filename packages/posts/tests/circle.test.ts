import { bytesToHex } from '@cosys/crypto';
import { identityFromSeed } from '@cosys/peer';
import { signAssertion, verifyAssertion } from '@cosys/peer/src/assertions';
import { sealCohortKey } from '@cosys/peer/src/cohort-key';
import type { SyncEntry } from '@cosys/record/row';
import type { RowView } from '@cosys/record/views';
import { describe, expect, it } from 'vitest';

import {
  audienceRoute,
  cohortMembers,
  cohortSuccessors,
  cohortUnits,
  membershipOf,
  namingOf,
  retiredCohorts,
} from '../src/audience.ts';
import { COHORT_KEY_KIND, cohortKeyOf } from '../src/cohort-key.ts';
import { createPost, createVote, revisePost } from '../src/create.ts';
import type { PostLookup } from '../src/gate.ts';
import { postArrivalRefusal } from '../src/landing.ts';

/**
 * Posts from the trust circle (founder, 2026-10-22): every family member's posts reach the
 * patient, and anyone the patient paired with may post to them; nothing is forwarded on.
 */

const seed = (n: number) => new Uint8Array(32).fill(n);
const PATIENT = identityFromSeed('patient-phone', seed(1));
const DAUGHTER = identityFromSeed('daughter-phone', seed(2));
const SON = identityFromSeed('son-phone', seed(3));
const CLINIC = identityFromSeed('clinic-desk', seed(6));
const FAMILY = identityFromSeed('family', seed(4));
const hex = (identity: { publicKey: Uint8Array }) => bytesToHex(identity.publicKey);
const at = '2026-10-22T05:00:00.000Z';
const NOW = Date.parse('2026-10-22T06:00:00.000Z');

const nothing: RowView = { name: 'none', attachments: false, project: () => null };
const lookup = (
  rows: readonly SyncEntry[] = [],
): PostLookup & { rowOf(id: string): SyncEntry | undefined } => ({
  kindOf: (id) => rows.find((row) => row.id === id)?.kind,
  kindsCarrying: () => [],
  rowOf: (id) => rows.find((row) => row.id === id),
});

const membership = (id: string, member: string) =>
  signAssertion(
    { id, deviceId: FAMILY.deviceId, occurredAt: at, recordedAt: at },
    { claim: 'paired_with', refs: [{ role: 'subject', to: member, kind: 'key' }], validFrom: at },
    FAMILY.secretKey,
  );
const verified = (row: SyncEntry) => {
  const result = verifyAssertion(row, { receiver: hex(PATIENT), clinics: [], now: NOW });
  if (!('payload' in result)) throw new Error(result.refused);
  return { id: row.id, payload: result.payload };
};
const memberships = [
  membership('01K8000000000000000000000P', hex(PATIENT)),
  membership('01K8000000000000000000000D', hex(DAUGHTER)),
  membership('01K8000000000000000000000S', hex(SON)),
];
const cohorts = cohortMembers(memberships.map(verified), NOW);

describe('a post arriving from the circle', () => {
  const fromDaughter = createPost(
    { key: hex(DAUGHTER), deviceId: DAUGHTER.deviceId },
    { audience: [hex(FAMILY)], text: 'Made your favourite dal tonight.' },
    lookup(),
    NOW,
  );
  const arrives = (row: SyncEntry, sender: string, known = cohorts) =>
    postArrivalRefusal(row, { sender, self: hex(PATIENT), cohorts: known, lookup: lookup() });

  it('lands from a family member, to the family the patient is in', () => {
    expect(arrives(fromDaughter, hex(DAUGHTER))).toBeNull();
  });

  it('lands from a clinic the patient paired with, addressed to the patient', () => {
    const fromClinic = createPost(
      { key: hex(CLINIC), deviceId: CLINIC.deviceId },
      { audience: [hex(PATIENT)], text: 'The clinic is closed on Saturday.' },
      lookup(),
      NOW,
    );
    expect(arrives(fromClinic, hex(CLINIC))).toBeNull();
  });

  it('is refused from anyone but its writer, and when it is for someone else', () => {
    expect(arrives(fromDaughter, hex(SON))).toBe('not_from_author');
    expect(arrives(fromDaughter, hex(DAUGHTER), new Map())).toBe('not_for_this_account');
    const toSon = createPost(
      { key: hex(DAUGHTER), deviceId: DAUGHTER.deviceId },
      { audience: [hex(SON)], text: 'Call me.' },
      lookup(),
      NOW,
    );
    expect(arrives(toSon, hex(DAUGHTER))).toBe('not_for_this_account');
  });

  it('takes a collaborator’s version from the collaborator, and a vote from its voter', () => {
    const shared = createPost(
      { key: hex(PATIENT), deviceId: PATIENT.deviceId },
      { audience: [hex(FAMILY)], text: 'Our trip.', collaborators: [hex(DAUGHTER)] },
      lookup(),
      NOW,
    );
    const version = revisePost(
      { key: hex(DAUGHTER), deviceId: DAUGHTER.deviceId },
      shared,
      { text: 'Our trip, with the bus times.' },
      lookup([shared]),
      NOW,
    );
    expect(arrives(version, hex(DAUGHTER))).toBeNull();
    const vote = createVote(
      { key: hex(SON), deviceId: SON.deviceId },
      { post: shared, vote: 'up' },
      lookup([shared]),
      NOW,
    );
    expect(
      postArrivalRefusal(vote, {
        sender: hex(SON),
        self: hex(PATIENT),
        cohorts,
        lookup: lookup([shared]),
      }),
    ).toBeNull();
    expect(arrives(vote, hex(SON))).toBe('cites_unheld');
  });
});

describe('what leaves an account', () => {
  const mine = createPost(
    { key: hex(PATIENT), deviceId: PATIENT.deviceId },
    { audience: [hex(FAMILY)], text: 'Walked with Aama.', collaborators: [hex(DAUGHTER)] },
    lookup(),
    NOW,
  );
  const fromDaughter = createPost(
    { key: hex(DAUGHTER), deviceId: DAUGHTER.deviceId },
    { audience: [hex(FAMILY)], text: 'Made dal.' },
    lookup(),
    NOW,
  );
  const route = (self: typeof PATIENT, peer: typeof PATIENT, rows: readonly SyncEntry[]) =>
    audienceRoute(
      {
        peer: hex(peer),
        self: hex(self),
        device: self.deviceId,
        cohorts,
        holds:
          self === PATIENT
            ? new Map([[hex(FAMILY), cohortUnits(memberships.map(verified)).get(hex(FAMILY))!]])
            : new Map(),
        lookup: lookup(rows),
        attachmentsOf: () => [],
      },
      nothing,
    );

  it('is its own posts, never a family member’s that landed there', () => {
    const atPatient = route(PATIENT, SON, [mine, fromDaughter]);
    expect(atPatient.project(mine)).toBe(mine);
    expect(atPatient.project(fromDaughter)).toBeNull();
  });

  it('lets a post’s files go wherever the post goes, whatever the inner view carries (2026-10-30)', () => {
    const atSon = route(PATIENT, SON, [mine, fromDaughter]);
    // `nothing` carries no attachments; the post's photograph still reaches its audience.
    expect(atSon.attachments).toBe(false);
    expect(atSon.rowAttachments?.(mine)).toBe(true);
    // A post that does not go to this peer takes no files there either.
    expect(atSon.rowAttachments?.(fromDaughter)).toBe(false);
    // Any other row is the inner view's, which has no answer, so its per-view rule holds.
    expect(atSon.rowAttachments?.(memberships[0]!)).toBeUndefined();
  });

  it('includes a version this install wrote of someone else’s post', () => {
    const version = revisePost(
      { key: hex(DAUGHTER), deviceId: DAUGHTER.deviceId },
      mine,
      { text: 'Walked with Aama, and Buwa came too.' },
      lookup([mine]),
      NOW,
    );
    expect(route(DAUGHTER, PATIENT, [mine, version]).project(version)).toBe(version);
    expect(route(DAUGHTER, PATIENT, [mine, version]).project(mine)).toBeNull();
  });

  it('carries the family’s memberships from the key’s holder to everyone it named, and only from there', () => {
    const removed = signAssertion(
      {
        id: '01K8000000000000000000000X',
        deviceId: FAMILY.deviceId,
        occurredAt: at,
        recordedAt: at,
      },
      {
        claim: 'revoked',
        refs: [{ role: 'subject', to: memberships[2]!.id, kind: 'entry' }],
        validFrom: at,
      },
      FAMILY.secretKey,
    );
    expect(membershipOf(removed)?.assertion.claim).toBe('revoked');
    // The son was removed, and still hears that he was.
    expect(route(PATIENT, SON, memberships).project(removed)).toBe(removed);
    expect(route(PATIENT, CLINIC, memberships).project(memberships[1]!)).toBeNull();
    // The daughter received the memberships; she does not hold the key, so they stay with her.
    expect(route(DAUGHTER, SON, memberships).project(memberships[1]!)).toBeNull();
  });
});

describe('a family member’s own name (ADR-24 §2 call 7; ADR-15 §4 as amended 2026-12-17; PLAN S4b)', () => {
  const naming = (who: typeof PATIENT, name: string, family = hex(FAMILY)) =>
    signAssertion(
      { id: '01K8000000000000000000000N', deviceId: who.deviceId, occurredAt: at, recordedAt: at },
      {
        claim: 'named_as',
        refs: [
          { role: 'subject', to: hex(who), kind: 'key' },
          { role: 'peer', to: family, kind: 'key' },
        ],
        validFrom: at,
        name,
      },
      who.secretKey,
    );
  const route = (self: typeof PATIENT, peer: typeof PATIENT, passes: boolean) =>
    audienceRoute(
      {
        peer: hex(peer),
        self: hex(self),
        device: self.deviceId,
        cohorts,
        ...(passes ? { passesNamesOf: hex(FAMILY) } : {}),
        lookup: lookup(),
        attachmentsOf: () => [],
      },
      // A grant that would carry everything: a naming still goes only where its own rule says.
      { name: 'full', attachments: true, project: (row) => row },
    );
  const sons = naming(SON, 'Ram');

  it('is read as a naming and never as a membership', () => {
    expect(namingOf(sons)).toMatchObject({ member: hex(SON), family: hex(FAMILY), name: 'Ram' });
    expect(membershipOf(sons)).toBeNull();
  });

  it('goes from the member to the rest of the family, and not back to the member', () => {
    expect(route(SON, DAUGHTER, false).project(sons)).toBe(sons);
    expect(route(SON, PATIENT, false).project(sons)).toBe(sons);
    expect(route(SON, CLINIC, false).project(sons)).toBeNull();
  });

  it('is passed on by the patient’s account to the others in her family, never to the member', () => {
    expect(route(PATIENT, DAUGHTER, true).project(sons)).toBe(sons);
    expect(route(PATIENT, SON, true).project(sons)).toBeNull();
    expect(route(PATIENT, CLINIC, true).project(sons)).toBeNull();
  });

  it('is passed on by no other account, whatever its grant carries', () => {
    expect(route(PATIENT, DAUGHTER, false).project(sons)).toBeNull();
    expect(route(DAUGHTER, PATIENT, false).project(sons)).toBeNull();
  });

  it('goes nowhere for a family the sender does not know', () => {
    const elsewhere = naming(SON, 'Ram', 'e'.repeat(64));
    expect(route(SON, DAUGHTER, false).project(elsewhere)).toBeNull();
    expect(route(PATIENT, DAUGHTER, true).project(elsewhere)).toBeNull();
  });
});

describe('a pairing that is not a membership', () => {
  it('is a bridge pairing, which names an origin, and is never read as one', () => {
    const pairing = signAssertion(
      {
        id: '01K8000000000000000000000B',
        deviceId: PATIENT.deviceId,
        occurredAt: at,
        recordedAt: at,
      },
      {
        claim: 'paired_with',
        refs: [
          { role: 'subject', to: hex(CLINIC), kind: 'key' },
          { role: 'origin', to: 'csv:lab-a/17', kind: 'origin' },
        ],
        validFrom: at,
      },
      PATIENT.secretKey,
    );
    expect(membershipOf(pairing)).toBeNull();
    expect(membershipOf(memberships[0]!)).not.toBeNull();
  });
});

describe('a family key taken back by rotating it (founder, 2026-11-11; ADR-24 §2)', () => {
  const NEW_FAMILY = identityFromSeed('family-2', seed(5));
  const rotated = signAssertion(
    { id: '01K8000000000000000000000R', deviceId: FAMILY.deviceId, occurredAt: at, recordedAt: at },
    {
      claim: 'rotated',
      refs: [{ role: 'subject', to: hex(NEW_FAMILY), kind: 'key' }],
      validFrom: at,
    },
    FAMILY.secretKey,
  );
  const underNew = (id: string, member: string) =>
    signAssertion(
      { id, deviceId: NEW_FAMILY.deviceId, occurredAt: at, recordedAt: at },
      { claim: 'paired_with', refs: [{ role: 'subject', to: member, kind: 'key' }], validFrom: at },
      NEW_FAMILY.secretKey,
    );

  it('is a membership row the circle reads, about the new key', () => {
    expect(membershipOf(rotated)?.assertion.claim).toBe('rotated');
    expect(cohortSuccessors([verified(rotated)]).get(hex(FAMILY))).toBe(hex(NEW_FAMILY));
    expect([...retiredCohorts([verified(rotated)])]).toEqual([hex(FAMILY)]);
  });

  it('leaves the old family with no members, and the new one with those re-signed', () => {
    const kept = [
      underNew('01K8000000000000000000001P', hex(PATIENT)),
      underNew('01K8000000000000000000001D', hex(DAUGHTER)),
    ];
    const after = cohortMembers([...memberships, rotated, ...kept].map(verified), NOW);
    expect(after.get(hex(FAMILY))).toBeUndefined();
    expect([...(after.get(hex(NEW_FAMILY)) ?? [])].sort()).toEqual(
      [hex(PATIENT), hex(DAUGHTER)].sort(),
    );
  });

  it('counts no membership the old key signs after it, whatever date it carries', () => {
    // A former holder still has the old key; a backdated membership under it adds no one.
    const backdated = '2026-01-01T00:00:00.000Z';
    const late = signAssertion(
      {
        id: '01K8000000000000000000002X',
        deviceId: FAMILY.deviceId,
        occurredAt: backdated,
        recordedAt: backdated,
      },
      {
        claim: 'paired_with',
        refs: [{ role: 'subject', to: hex(CLINIC), kind: 'key' }],
        validFrom: backdated,
      },
      FAMILY.secretKey,
    );
    const after = cohortMembers([...memberships, rotated, late].map(verified), NOW);
    expect(after.get(hex(FAMILY))).toBeUndefined();
  });

  it('is refused when it names its own key, so it retires nothing', () => {
    const toItself = signAssertion(
      {
        id: '01K8000000000000000000000Q',
        deviceId: FAMILY.deviceId,
        occurredAt: at,
        recordedAt: at,
      },
      {
        claim: 'rotated',
        refs: [{ role: 'subject', to: hex(FAMILY), kind: 'key' }],
        validFrom: at,
      },
      FAMILY.secretKey,
    );
    const result = verifyAssertion(toItself, { receiver: hex(PATIENT), clinics: [], now: NOW });
    expect('payload' in result).toBe(false);
  });
});

describe('the family key handed to one member (founder, 2026-11-11; ADR-24 §2)', () => {
  const handOver = (to: typeof PATIENT, deviceId = PATIENT.deviceId): SyncEntry => ({
    ...memberships[0]!,
    id: '01K8000000000000000000003K',
    kind: COHORT_KEY_KIND,
    deviceId,
    payload: JSON.stringify(sealCohortKey(seed(4), hex(to))),
  });
  const route = (holds: boolean, peer: typeof PATIENT, row: SyncEntry) =>
    audienceRoute(
      {
        peer: hex(peer),
        self: hex(PATIENT),
        device: PATIENT.deviceId,
        cohorts,
        holds: holds ? new Map([[hex(FAMILY), new Set([hex(PATIENT), hex(DAUGHTER)])]]) : new Map(),
        lookup: lookup([row]),
        attachmentsOf: () => [],
      },
      nothing,
    ).project(row);

  it('reads as the sealed key of the family it names, for the member it names', () => {
    const row = handOver(DAUGHTER);
    expect(cohortKeyOf(row)?.cohort).toBe(hex(FAMILY));
    expect(cohortKeyOf(row)?.member).toBe(hex(DAUGHTER));
    expect(cohortKeyOf({ ...row, payload: '{"v":1}' })).toBeNull();
  });

  it('goes to that member alone, from the install that wrote it, while this account holds the family', () => {
    const row = handOver(DAUGHTER);
    expect(route(true, DAUGHTER, row)).toBe(row);
    expect(route(true, SON, row)).toBeNull();
    expect(route(false, DAUGHTER, row)).toBeNull();
    expect(route(true, DAUGHTER, handOver(DAUGHTER, 'another-install'))).toBeNull();
  });
});
