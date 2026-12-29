import { describe, expect, it } from 'vitest';

import { createPost } from '../src/create.ts';
import { postArrivalRefusal } from '../src/landing.ts';
import { parsePostPayload } from '../src/schema.ts';
import { POST_V2, repliesOpen } from '../src/versions.ts';
import '../src/kinds.ts';

/** A post's version 2, replies off (ADR-24 §7; PLAN M30-5). */
const ME = 'a'.repeat(64);
const HER = 'b'.repeat(64);
const POST = '01K9000000000000000000000A';
const v1 = {
  refs: [
    { role: 'author', to: ME, kind: 'key' },
    { role: 'audience', to: HER, kind: 'key' },
  ],
  text: 'the garden',
};

describe('replies off', () => {
  it('is a version 2 field, and a version 1 post is read as before', () => {
    expect(parsePostPayload('public:post', JSON.stringify(v1))).not.toBeNull();
    expect(
      parsePostPayload('public:post', JSON.stringify({ ...v1, v: 2, replies: 'off' })),
    ).not.toBeNull();
    expect(parsePostPayload('public:post', JSON.stringify({ ...v1, replies: 'off' }))).toBeNull();
    expect(repliesOpen(v1)).toBe(true);
    expect(repliesOpen({ ...v1, v: 2, replies: 'off' })).toBe(false);
  });

  it('downgrades to the version 1 post an older phone reads, losing only that replies were off', () => {
    expect(POST_V2.downgrade({ ...v1, v: 2, replies: 'off' })).toEqual(v1);
    expect(POST_V2.downgrade(POST_V2.upgrade(v1))).toEqual(v1);
  });

  it('refuses a reply to a post that turned replies off, and lands one to a post that did not', () => {
    const reply = {
      kind: 'public:post',
      payload: JSON.stringify({
        refs: [
          { role: 'author', to: HER, kind: 'key' },
          { role: 'audience', to: ME, kind: 'key' },
          { role: 'reply_to', to: POST, kind: 'entry' },
        ],
        text: 'lovely',
      }),
    };
    const context = (closed: boolean) => ({
      sender: HER,
      self: ME,
      cohorts: new Map(),
      lookup: { kindOf: () => 'public:post', kindsCarrying: () => [] },
      repliesClosed: (id: string) => closed && id === POST,
    });
    expect(postArrivalRefusal(reply, context(true))).toBe('replies_off');
    expect(postArrivalRefusal(reply, context(false))).toBeNull();
  });
});

describe('writing a post with replies off', () => {
  it('writes a version 2 payload, and a post with replies on stays version 1', () => {
    const lookup = { kindOf: () => undefined, kindsCarrying: () => [] };
    const author = { key: ME, deviceId: 'phone' };
    const closed = JSON.parse(
      createPost(author, { audience: [HER], text: 'x', replies: 'off' }, lookup).payload,
    );
    expect(closed).toMatchObject({ v: 2, replies: 'off' });
    expect(repliesOpen(closed)).toBe(false);
    const open = JSON.parse(createPost(author, { audience: [HER], text: 'x' }, lookup).payload);
    expect(open.v).toBeUndefined();
  });
});
