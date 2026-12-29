import { describe, expect, it } from 'vitest';

import { readConversations, type PostsProjection } from '../src/conversations.ts';
import { CONVERSATIONS } from '../src/core.ts';
import { loadPlugin, PluginRefused } from '../src/host.ts';

/**
 * The conversations plugin, the real module, in the host (ADR-21 §7; PLAN M22-3). Its logic has
 * its own Rust tests (`modules/conversations`); these are about the module as the app runs it.
 */

const PROJECTION: PostsProjection = {
  me: 'me',
  posts: [
    { id: '01A', author: 'asha', at: 1000 },
    { id: '01B', author: 'me', at: 2000, reply_to: '01A' },
    { id: '01C', author: 'ram', at: 3000 },
  ],
  reshares: [
    { id: '01D', author: 'ram', at: 4000, subject: '01A', quote: false },
    { id: '01E', author: 'me', at: 5000, subject: '01C', quote: false },
    { id: '01F', author: 'asha', at: 6000, subject: '01C', quote: false },
  ],
  reactions: [{ id: '01G', author: 'me', subject: '01A', mark: '❤' }],
};

const load = () => loadPlugin(CONVERSATIONS.module(), CONVERSATIONS.manifest);

describe('the conversations module', () => {
  it('is the module its manifest pins, and imports only what it is granted', async () => {
    const plugin = await load();
    expect(plugin.manifest.id).toBe('conversations');
    const changed = CONVERSATIONS.module();
    changed[100] = changed[100]! ^ 1;
    await expect(loadPlugin(changed, CONVERSATIONS.manifest)).rejects.toBeInstanceOf(PluginRefused);
  });

  it('describes a timeline by time, a repost moving its post up', async () => {
    const plugin = await load();
    const { view } = readConversations(
      plugin.call({ type: 'timeline' }, { posts: PROJECTION }),
      PROJECTION,
    );
    expect(view?.items.map((item) => item.id)).toEqual(['01C', '01A', '01B']);
    expect(view?.items[0]).toMatchObject({
      reposted_by: ['asha', 'me'],
      reposts: 2,
      reposted: true,
    });
    expect(view?.items[1]).toMatchObject({
      replies: 1,
      reactions: [{ mark: '❤', count: 1, mine: true }],
    });
  });

  it('describes a thread root first', async () => {
    const plugin = await load();
    const { view } = readConversations(
      plugin.call({ type: 'thread', post: '01B' }, { posts: PROJECTION }),
      PROJECTION,
    );
    expect(view).toMatchObject({ view: 'thread', focus: '01B' });
    expect(view?.items.map((item) => [item.id, item.role])).toEqual([
      ['01A', 'ancestor'],
      ['01B', 'focus'],
    ]);
  });

  it('suggests one row for each action, and takes back the reader’s own repost', async () => {
    const plugin = await load();
    const suggest = (type: string, post: string) =>
      readConversations(plugin.call({ type, post }, { posts: PROJECTION }), PROJECTION).suggestion;
    expect(suggest('reply', '01A')).toEqual({ kind: 'public:post', reply_to: '01A' });
    expect(suggest('repost', '01A')).toEqual({
      kind: 'public:reshare',
      subject: '01A',
      quote: false,
    });
    expect(suggest('repost', '01C')).toEqual({ kind: 'retract', row: '01E', subject: '01C' });
    expect(suggest('quote', '01C')).toEqual({
      kind: 'public:reshare',
      subject: '01C',
      quote: true,
    });
    expect(suggest('react', '01A')).toEqual({
      kind: 'public:reaction',
      subject: '01A',
      mine: [{ mark: '❤', row: '01G' }],
    });
    expect(suggest('reply', 'nope')).toBeNull();
  });

  it('says nothing when the patient has not given it the posts', async () => {
    const plugin = await load();
    expect(plugin.call({ type: 'timeline' }, {})).toEqual({
      view: null,
      suggestion: null,
      rendered: null,
    });
  });
});

describe('what the app takes from a conversations plugin', () => {
  const row = (id: string, extra: object = {}) => ({
    node: 'row',
    id,
    depth: 0,
    role: 'timeline',
    replies: 0,
    reposts: 0,
    quotes: 0,
    reactions: [],
    reposted: false,
    ...extra,
  });
  const read = (view: unknown, suggestion: unknown = null) =>
    readConversations({ view, suggestion }, PROJECTION);

  it('drops a view naming a row or a person the projection did not hold', () => {
    expect(read({ view: 'timeline', items: [row('01A')] }).view).not.toBeNull();
    expect(read({ view: 'timeline', items: [row('01Z')] }).view).toBeNull();
    expect(
      read({ view: 'timeline', items: [row('01A', { reposted_by: ['mallory'] })] }).view,
    ).toBeNull();
    expect(
      read({
        view: 'timeline',
        items: [{ node: 'missing', id: '01A', depth: 0, role: 'ancestor' }],
      }).view,
    ).toBeNull();
  });

  it('drops a view that is not the vocabulary, words included', () => {
    expect(
      read({ view: 'timeline', items: [row('01A', { text: 'Take two tablets' })] }).view,
    ).toBeNull();
    expect(read({ view: 'ranking', items: [] }).view).toBeNull();
    expect(read('<b>hello</b>').view).toBeNull();
  });

  it('takes back only the reader’s own repost of that post, and lists only the reader’s own reactions', () => {
    expect(read(null, { kind: 'retract', row: '01D', subject: '01A' }).suggestion).toBeNull();
    expect(read(null, { kind: 'retract', row: '01E', subject: '01A' }).suggestion).toBeNull();
    expect(read(null, { kind: 'retract', row: '01G', subject: '01A' }).suggestion).toBeNull();
    expect(read(null, { kind: 'retract', row: '01E', subject: '01C' }).suggestion).not.toBeNull();
    expect(
      read(null, { kind: 'public:reaction', subject: '01C', mine: [{ mark: '❤', row: '01G' }] })
        .suggestion,
    ).toBeNull();
    expect(read(null, { kind: 'public:vitals', subject: '01A' }).suggestion).toBeNull();
  });
});
