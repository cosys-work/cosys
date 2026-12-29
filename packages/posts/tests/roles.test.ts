import { bytesToHex } from '@cosys/crypto';
import { identityFromSeed } from '@cosys/peer';
import { signAssertion, verifyAssertion } from '@cosys/peer/src/assertions';
import { describe, expect, it } from 'vitest';

import { cohortMembers } from '../src/audience.ts';
import { createPost, createView, createVote, PostRefused, revisePost } from '../src/create.ts';
import { postContentOf, sniffMediaType } from '../src/formats.ts';
import type { PostLookup } from '../src/gate.ts';
import { audienceOf, authorOf, collaboratorsOf, parsePostPayload } from '../src/schema.ts';
import { tallyOf } from '../src/tally.ts';

/**
 * The roles the founder added on 2026-10-22 (ADR-24 §7): collaborators who write new versions,
 * votes whose totals are shown and never ranked, a per-post choice of who learns it was opened,
 * a membership that ends by revocation, and the formats a post may carry.
 */

const A = { key: 'a'.repeat(64), deviceId: 'phone-a' };
const B = { key: 'b'.repeat(64), deviceId: 'phone-b' };
const C = { key: 'c'.repeat(64), deviceId: 'phone-c' };
const COHORT = 'f'.repeat(64);
const lookup: PostLookup = {
  kindOf: (id) => (id.startsWith('01') ? 'public:post' : undefined),
  kindsCarrying: () => [],
};
const post = (views?: 'none' | 'author' | 'audience') =>
  createPost(
    A,
    {
      audience: [COHORT],
      text: 'Walked to the temple today.',
      collaborators: [B.key],
      ...(views ? { views } : {}),
    },
    lookup,
    Date.UTC(2026, 9, 22),
  );

describe('collaborators', () => {
  it('may write a new version, which keeps who it is for and who may edit it', () => {
    const original = post();
    const revised = revisePost(
      B,
      original,
      { text: 'Walked to the temple and back today.' },
      lookup,
    );
    expect(revised.supersedesId).toBe(original.id);
    expect(revised.deviceId).toBe('phone-b');
    const payload = parsePostPayload('public:post', revised.payload)!;
    expect(authorOf(payload)).toBe(A.key);
    expect(audienceOf(payload)).toEqual([COHORT]);
    expect(collaboratorsOf(payload)).toEqual([B.key]);
  });

  it('is someone the author named: anyone else is refused', () => {
    expect(() => revisePost(C, post(), { text: 'Mine now.' }, lookup)).toThrow(PostRefused);
    expect(
      revisePost(A, post(), { text: 'The author edits.' }, lookup).supersedesId,
    ).not.toBeNull();
  });
});

describe('votes', () => {
  it('count each voter once, by their latest, and say only two numbers about one post', () => {
    const target = post();
    const votes = [
      createVote(B, { post: target, vote: 'up' }, lookup, Date.UTC(2026, 9, 22, 1)),
      createVote(C, { post: target, vote: 'up' }, lookup, Date.UTC(2026, 9, 22, 2)),
      createVote(C, { post: target, vote: 'down' }, lookup, Date.UTC(2026, 9, 22, 3)),
    ];
    expect(tallyOf(target.id, votes, C.key)).toEqual({ up: 1, down: 1, mine: 'down' });
    expect(tallyOf(target.id, votes, A.key).mine).toBeNull();
    expect(tallyOf('01OTHERPOST00000000000000X', votes, A.key)).toEqual({
      up: 0,
      down: 0,
      mine: null,
    });
  });

  it('go to the post’s audience', () => {
    const vote = createVote(B, { post: post(), vote: 'up' }, lookup);
    expect(audienceOf(parsePostPayload('public:vote', vote.payload)!)).toEqual([COHORT]);
  });
});

describe('who learns a post was opened', () => {
  it('is nobody by default, so no row is written', () => {
    expect(createView(B, post(), lookup)).toBeNull();
    expect(createView(B, post('none'), lookup)).toBeNull();
  });

  it('is the author alone, or the whole audience, as the post chose', () => {
    const toAuthor = createView(B, post('author'), lookup)!;
    expect(audienceOf(parsePostPayload('public:view', toAuthor.payload)!)).toEqual([A.key]);
    const toAll = createView(B, post('audience'), lookup)!;
    expect(audienceOf(parsePostPayload('public:view', toAll.payload)!)).toEqual([COHORT]);
  });

  it('is never written for the author opening their own post', () => {
    expect(createView(A, post('audience'), lookup)).toBeNull();
  });
});

describe('a membership', () => {
  const K = identityFromSeed('cohort', new Uint8Array(32).fill(4));
  const member = bytesToHex(new Uint8Array(32).fill(9));
  const at = '2026-10-22T05:00:00.000Z';
  const NOW = Date.parse('2026-10-22T06:00:00.000Z');
  const verified = (row: ReturnType<typeof signAssertion>) => {
    const result = verifyAssertion(row, { receiver: member, clinics: [], now: NOW });
    if (!('payload' in result)) throw new Error(result.refused);
    return { id: row.id, payload: result.payload };
  };
  const paired = signAssertion(
    { id: '01K8000000000000000000000P', deviceId: 'cohort', occurredAt: at, recordedAt: at },
    { claim: 'paired_with', refs: [{ role: 'subject', to: member, kind: 'key' }], validFrom: at },
    K.secretKey,
  );
  const revoke = (seed: Uint8Array) =>
    signAssertion(
      { id: '01K8000000000000000000000R', deviceId: 'cohort', occurredAt: at, recordedAt: at },
      {
        claim: 'revoked',
        refs: [{ role: 'subject', to: paired.id, kind: 'entry' }],
        validFrom: at,
      },
      seed,
    );

  it('ends when a holder of the cohort’s key revokes it, and not when anyone else does', () => {
    const cohort = bytesToHex(K.publicKey);
    expect(
      cohortMembers([verified(paired)], NOW)
        .get(cohort)
        ?.has(member),
    ).toBe(true);
    expect(
      cohortMembers([verified(paired), verified(revoke(new Uint8Array(32).fill(5)))], NOW)
        .get(cohort)
        ?.has(member),
    ).toBe(true);
    expect(
      cohortMembers([verified(paired), verified(revoke(K.secretKey))], NOW).get(cohort),
    ).toBeUndefined();
  });
});

describe('what a post may carry', () => {
  const bytes = (...values: number[]) => new Uint8Array(values);
  const text = (value: string) => new TextEncoder().encode(value);

  it('is read from the bytes: images, audio, video, PDF and plain text', () => {
    expect(sniffMediaType(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(sniffMediaType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe('image/png');
    expect(sniffMediaType(text('%PDF-1.7\n'))).toBe('application/pdf');
    expect(sniffMediaType(text('OggS\u0000'))).toBe('audio/ogg');
    expect(sniffMediaType(bytes(0, 0, 0, 0x18, ...text('ftypmp42')))).toBe('video/mp4');
    expect(postContentOf(text('नमस्ते, I walked today.'))).toEqual({
      mediaType: 'text/plain',
      content: 'text',
    });
  });

  it('refuses markup, scripts, executables and archives, whatever they are called', () => {
    expect(sniffMediaType(text('<svg onload="alert(1)"></svg>'))).toBeNull();
    expect(sniffMediaType(text('<!doctype html><script></script>'))).toBeNull();
    expect(sniffMediaType(bytes(0x4d, 0x5a, 0x90, 0x00))).toBeNull();
    expect(sniffMediaType(bytes(0x50, 0x4b, 0x03, 0x04))).toBeNull();
    expect(sniffMediaType(bytes(0x7f, 0x45, 0x4c, 0x46))).toBeNull();
  });
});
