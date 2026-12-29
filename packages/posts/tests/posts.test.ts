import {
  isControlKind,
  isKind,
  modalityOf,
  registerKinds,
  travelsUnderGrant,
} from '@cosys/record/kinds';
import { entryRef, isRefRole, keyRef } from '@cosys/record/refs';
import { describe, expect, it } from 'vitest';

import { createPost, createProfile, createReaction, createReshare, PostRefused } from '../src/create.ts';
import { postGateProblems, type PostLookup } from '../src/gate.ts';
import { POST_KINDS, POST_REF_ROLES, POSTS } from '../src/kinds.ts';
import {
  POST_TEXT_MAX,
  postPayloadSchema,
  profilePayloadSchema,
  reactionPayloadSchema,
  resharePayloadSchema,
} from '../src/schema.ts';

/**
 * The posts modality's registrations, its shapes and its gate (ADR-24 §1, §3).
 *
 * A record that is not a post is played here by a kind registered for the test, `test_record`,
 * which travels under a grant as a reading does. The gate refuses it for being outside the
 * `public:` class, not for being health, so the stand-in is the whole of the rule: the suite
 * loads no other modality, which is the point of it (founder, F6).
 */

registerKinds('test-record', { test_record: { travels: true } });

const AUTHOR = { key: 'a'.repeat(64), deviceId: 'device-a' };
const COHORT = 'c'.repeat(64);
const SOMEONE = 'e'.repeat(64);
const POST_ID = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Y';
const RECORD_ID = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Z';
const PHOTO = 'f'.repeat(64);

/** A store holding one post and one record, and a photograph the record carries. */
const lookup: PostLookup = {
  kindOf: (id) => ({ [POST_ID]: 'public:post', [RECORD_ID]: 'test_record' })[id],
  kindsCarrying: (sha) => (sha === PHOTO ? ['test_record'] : []),
};

describe('the posts modality', () => {
  it('registers its kinds, none of which an ordinary grant carries, and its roles', () => {
    for (const kind of POST_KINDS) {
      expect(isKind(kind)).toBe(true);
      expect(modalityOf(kind)).toBe(POSTS);
      expect(travelsUnderGrant(kind)).toBe(false);
      expect(isControlKind(kind)).toBe(false);
    }
    for (const role of POST_REF_ROLES) expect(isRefRole(role)).toBe(true);
  });
});

describe('what a post says', () => {
  const addressed = [keyRef('author', AUTHOR.key), keyRef('audience', COHORT)];

  it('names one author and at least one audience, by key', () => {
    expect(
      postPayloadSchema.safeParse({ refs: addressed, text: 'Walked to the market today.' }).success,
    ).toBe(true);
    const twoAuthors = [...addressed, keyRef('author', SOMEONE)];
    expect(postPayloadSchema.safeParse({ refs: twoAuthors, text: 'x' }).success).toBe(false);
    const noAudience = [keyRef('author', AUTHOR.key), keyRef('mention', SOMEONE)];
    expect(postPayloadSchema.safeParse({ refs: noAudience, text: 'x' }).success).toBe(false);
    const audienceAsRow = [keyRef('author', AUTHOR.key), entryRef('audience', POST_ID)];
    expect(postPayloadSchema.safeParse({ refs: audienceAsRow, text: 'x' }).success).toBe(false);
  });

  it('answers at most one row, and a reaction and a reshare are about exactly one', () => {
    const twoReplies = [
      ...addressed,
      entryRef('reply_to', POST_ID),
      entryRef('reply_to', RECORD_ID),
    ];
    expect(postPayloadSchema.safeParse({ refs: twoReplies, text: 'x' }).success).toBe(false);
    expect(reactionPayloadSchema.safeParse({ refs: addressed, reaction: '🙏' }).success).toBe(
      false,
    );
    const about = [...addressed, entryRef('subject', POST_ID)];
    expect(reactionPayloadSchema.safeParse({ refs: about, reaction: '🙏' }).success).toBe(true);
    expect(resharePayloadSchema.safeParse({ refs: about }).success).toBe(true);
    expect(resharePayloadSchema.safeParse({ refs: addressed }).success).toBe(false);
  });

  it('takes any emoji as a reaction, the longest sequences included, and refuses a sentence', () => {
    const about = [...addressed, entryRef('subject', POST_ID)];
    const marks = [
      '\u{1F469}\u{1F3FB}\u200D\u2764\uFE0F\u200D\u{1F48B}\u200D\u{1F468}\u{1F3FC}', // kiss, two skin tones
      '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}', // a tag-sequence flag
      '\u{1F9D1}\u200D\u{1F9D1}\u200D\u{1F9D2}\u200D\u{1F9D2}', // a family of four
      '\u{1F3C3}\u{1F3FD}\u200D\u2640\uFE0F\u200D\u27A1\uFE0F', // a runner facing right
      'thanks',
    ];
    for (const reaction of marks) {
      expect(reactionPayloadSchema.safeParse({ refs: about, reaction }).success).toBe(true);
    }
    const sentence = 'thank you so much';
    expect(reactionPayloadSchema.safeParse({ refs: about, reaction: sentence }).success).toBe(
      false,
    );
  });

  it('refuses a role its kind does not name, a field nobody expected, and text past one row', () => {
    const subjectOnPost = [...addressed, entryRef('subject', POST_ID)];
    expect(postPayloadSchema.safeParse({ refs: subjectOnPost, text: 'x' }).success).toBe(false);
    expect(postPayloadSchema.safeParse({ refs: addressed, text: 'x', glucose: 140 }).success).toBe(
      false,
    );
    expect(
      postPayloadSchema.safeParse({ refs: addressed, text: 'x'.repeat(POST_TEXT_MAX + 1) }).success,
    ).toBe(false);
    expect(postPayloadSchema.safeParse({ refs: addressed, text: '' }).success).toBe(false);
  });
});

describe('the gate', () => {
  it('lets a post answer a post, and a reaction or reshare be about one', () => {
    expect(
      createPost(AUTHOR, { audience: [COHORT], text: 'Me too.', replyTo: POST_ID }, lookup).kind,
    ).toBe('public:post');
    expect(
      createReaction(AUTHOR, { subject: POST_ID, audience: [COHORT], reaction: '🙏' }, lookup).kind,
    ).toBe('public:reaction');
    expect(createReshare(AUTHOR, { subject: POST_ID, audience: [SOMEONE] }, lookup).kind).toBe(
      'public:reshare',
    );
  });

  it('refuses a post that cites a record, or a row its author does not hold, before it is written', () => {
    const cites = (replyTo: string) => () =>
      createPost(AUTHOR, { audience: [COHORT], text: 'Look.', replyTo }, lookup);
    expect(cites(RECORD_ID)).toThrow(PostRefused);
    expect(cites(RECORD_ID)).toThrow(/cites_non_public/);
    expect(cites('01K5RJ4Z9P8Q7M6N5T4V3W2X10')).toThrow(/cites_unheld/);
    expect(() => createReshare(AUTHOR, { subject: RECORD_ID, audience: [COHORT] }, lookup)).toThrow(
      /cites_non_public/,
    );
  });

  it('refuses a row that carries an attachment a record carries too', () => {
    const post = createPost(
      AUTHOR,
      { audience: [COHORT], text: 'A photograph of my own.' },
      lookup,
    );
    expect(postGateProblems(post, ['0'.repeat(64)], lookup)).toEqual([]);
    expect(postGateProblems(post, [PHOTO], lookup)).toEqual(['attachment_non_public']);
  });

  // ADR-24 §3 as amended 2026-10-30 (PLAN M25-10): the host may name a kind a photograph can be
  // posted from; this package names none, and a host that says nothing keeps the old rule.
  it('lets a photograph through only when every record carrying it is of a kind the host names', () => {
    const post = createPost(AUTHOR, { audience: [COHORT], text: 'Lunch.' }, lookup);
    const host = (kinds: readonly string[], postable: readonly string[]): PostLookup => ({
      ...lookup,
      kindsCarrying: (sha) => (sha === PHOTO ? kinds : []),
      postableCarrier: (kind) => postable.includes(kind),
    });
    expect(postGateProblems(post, [PHOTO], host(['test_record'], ['test_record']))).toEqual([]);
    expect(postGateProblems(post, [PHOTO], host(['test_record', 'other_record'], ['test_record']))).toEqual([
      'attachment_non_public',
    ]);
    expect(postGateProblems(post, [PHOTO], host(['test_record'], []))).toEqual(['attachment_non_public']);
  });

  it('sees a post’s files at writing, so one a record carries is refused before it is written', () => {
    const write = (postable: readonly string[]) => () =>
      createPost(
        AUTHOR,
        { audience: [COHORT], text: 'Lunch.', attachments: [PHOTO] },
        { ...lookup, postableCarrier: (kind) => postable.includes(kind) },
      );
    expect(write([])).toThrow(/attachment_non_public/);
    expect(write(['test_record'])).not.toThrow();
  });

  it('refuses a row that is not a post, or not its kind’s shape', () => {
    expect(postGateProblems({ kind: 'test_record', payload: '{}' }, [], lookup)).toEqual(['shape']);
    expect(postGateProblems({ kind: 'public:post', payload: '{' }, [], lookup)).toEqual(['shape']);
  });

  it('refuses a payload that would not fit in one row', () => {
    const audience = Array.from({ length: 60 }, (_, index) => index.toString(16).padStart(64, '0'));
    expect(() =>
      createPost(AUTHOR, { audience, text: '\u0001'.repeat(POST_TEXT_MAX) }, lookup),
    ).toThrow(/longer than one row/);
  });
});

/** A profile in the public posts app (ADR-25 §3, Accepted 2026-10-30; PLAN M23). */
describe('a profile', () => {
  const PICTURE = '01K5RJ4Z9P8Q7M6N5T4V3W2XP1';

  it('is a display name and a picture, and nothing else', () => {
    const row = createProfile(AUTHOR, { audience: [COHORT], name: 'Hill walker', picture: PICTURE }, lookup);
    expect(JSON.parse(row.payload)).toMatchObject({ name: 'Hill walker', picture: PICTURE });
    expect(profilePayloadSchema.safeParse({ ...JSON.parse(row.payload), legalName: 'Ram Bahadur' }).success).toBe(false);
  });

  it('refuses a name that is not one short line, and a picture that is not an attachment id', () => {
    for (const name of ['', 'two\nlines', ' padded ', 'x'.repeat(65)])
      expect(() => createProfile(AUTHOR, { audience: [COHORT], name }, lookup)).toThrow(PostRefused);
    expect(() => createProfile(AUTHOR, { audience: [COHORT], name: 'Ok', picture: 'photo.jpg' }, lookup)).toThrow(PostRefused);
  });

  it('carries one file when it names a picture, and none when it does not', () => {
    const named = createProfile(AUTHOR, { audience: [COHORT], name: 'Hill walker', picture: PICTURE }, lookup);
    expect(postGateProblems(named, ['1'.repeat(64)], lookup)).toEqual([]);
    expect(postGateProblems(named, ['1'.repeat(64), '2'.repeat(64)], lookup)).toEqual(['shape']);
    const bare = createProfile(AUTHOR, { audience: [COHORT], name: 'Hill walker' }, lookup);
    expect(postGateProblems(bare, ['1'.repeat(64)], lookup)).toEqual(['shape']);
  });
});
