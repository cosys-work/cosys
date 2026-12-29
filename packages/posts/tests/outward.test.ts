import { describe, expect, it } from 'vitest';

import { createFollows, createOutward, createPost, PostRefused } from '../src/create.ts';
import { postGateProblems, type PostLookup } from '../src/gate.ts';
import { outwardText, photoMarkdown } from '../src/markdown.ts';
import { parsePostPayload } from '../src/schema.ts';

/**
 * A post's words outside the circle (founder, 2026-10-24; ADR-22 §5 as amended): the post names
 * the bridge, and a `public:outward` row carries the signed event to the bridge alone. The
 * signature is the bridge's to check (`@cosys/peer`'s `verifyNostrEvent`); here only the shape.
 */
const AUTHOR = { key: 'a'.repeat(64), deviceId: 'device-a' };
const FAMILY = 'c'.repeat(64);
const BRIDGE = 'b'.repeat(64);
const POST_ID = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Y';
const OTHER_ID = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Z';
const lookup: PostLookup = {
  kindOf: (id) => ({ [POST_ID]: 'public:post', [OTHER_ID]: 'public:reaction' })[id],
  kindsCarrying: () => [],
};
const note = {
  id: '1'.repeat(64),
  pubkey: '2'.repeat(64),
  created_at: 1_790_000_000,
  kind: 1 as const,
  tags: [],
  content: 'Walked to the market.',
  sig: '3'.repeat(128),
};

describe('a post that also goes outside the circle', () => {
  it('names the bridge, once, so everyone it reaches sees that it left', () => {
    const post = createPost(AUTHOR, { audience: [FAMILY], text: 'hello', beyond: BRIDGE }, lookup);
    const refs = parsePostPayload('public:post', post.payload)!.refs;
    expect(refs).toContainEqual(expect.objectContaining({ role: 'beyond', to: BRIDGE }));
    expect(refs.filter((ref) => ref.role === 'audience').map((ref) => ref.to)).toEqual([FAMILY]);
  });
});

describe('the outward row', () => {
  it('is addressed to the bridge alone and is about the post', () => {
    const row = createOutward(AUTHOR, { post: POST_ID, bridge: BRIDGE, event: note }, lookup);
    const refs = parsePostPayload('public:outward', row.payload)!.refs;
    expect(refs.filter((ref) => ref.role === 'audience').map((ref) => ref.to)).toEqual([BRIDGE]);
    expect(refs).toContainEqual(expect.objectContaining({ role: 'subject', to: POST_ID }));
  });

  it('carries words alone: no tags on a note, and no file', () => {
    expect(() =>
      createOutward(
        AUTHOR,
        { post: POST_ID, bridge: BRIDGE, event: { ...note, tags: [['p', '4'.repeat(64)]] } },
        lookup,
      ),
    ).toThrow(PostRefused);
    const row = createOutward(AUTHOR, { post: POST_ID, bridge: BRIDGE, event: note }, lookup);
    expect(postGateProblems(row, ['f'.repeat(64)], lookup)).toEqual(['shape']);
  });

  it('is about a post and nothing else', () => {
    expect(() =>
      createOutward(AUTHOR, { post: OTHER_ID, bridge: BRIDGE, event: note }, lookup),
    ).toThrow(PostRefused);
  });

  it('may be a deletion naming the events it removes, saying nothing', () => {
    const deletion = {
      ...note,
      kind: 5 as const,
      content: '',
      tags: [
        ['e', note.id],
        ['k', '1'],
      ],
    };
    expect(() =>
      createOutward(AUTHOR, { post: POST_ID, bridge: BRIDGE, event: deletion }, lookup),
    ).not.toThrow();
    expect(() =>
      createOutward(
        AUTHOR,
        { post: POST_ID, bridge: BRIDGE, event: { ...deletion, content: 'bye' } },
        lookup,
      ),
    ).toThrow(PostRefused);
  });
});

describe('the words that go outside the circle', () => {
  it('leave every photograph behind', () => {
    const id = '01K5RJ4Z9P8Q7M6N5T4V3W2X1Y';
    expect(outwardText(`Today.\n\n${photoMarkdown(id)}\n\n\nA long walk.`)).toBe(
      'Today.\n\nA long walk.',
    );
  });
});

describe('who the bridge brings notes in from', () => {
  it('is Nostr keys and nothing else, each once, sorted, to the bridge alone', () => {
    const k1 = '9'.repeat(64);
    const k2 = '1'.repeat(64);
    const row = createFollows(AUTHOR, { bridge: BRIDGE, keys: [k1, k2, k1] }, lookup);
    const payload = JSON.parse(row.payload) as {
      keys: string[];
      refs: { role: string; to: string }[];
    };
    expect(payload.keys).toEqual([k2, k1]);
    expect(Object.keys(payload).sort()).toEqual(['keys', 'refs']);
    expect(payload.refs.filter((ref) => ref.role === 'audience').map((ref) => ref.to)).toEqual([
      BRIDGE,
    ]);
  });

  it('refuses anything that is not a key', () => {
    expect(() => createFollows(AUTHOR, { bridge: BRIDGE, keys: ['npub1x'] }, lookup)).toThrow(
      PostRefused,
    );
  });

  it('supersedes the list before it', () => {
    const first = createFollows(AUTHOR, { bridge: BRIDGE, keys: [] }, lookup);
    const second = createFollows(AUTHOR, { bridge: BRIDGE, keys: [], previous: first.id }, lookup);
    expect(second.supersedesId).toBe(first.id);
  });
});
