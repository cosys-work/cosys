import { describe, expect, it } from 'vitest';

import { createPost, PostRefused, revisePost } from '../src/create.ts';
import type { PostLookup } from '../src/gate.ts';
import { attachmentIdOf, attachmentRefsOf, photoMarkdown, plainTextOf } from '../src/markdown.ts';
import { parsePostPayload, POST_TEXT_MAX, type PostPayload } from '../src/schema.ts';

/** Words in Markdown and the editor's state (founder, 2026-10-22, ADR-24 §7). */

const A = { key: 'a'.repeat(64), deviceId: 'phone-a' };
const B = { key: 'b'.repeat(64), deviceId: 'phone-b' };
const lookup: PostLookup = { kindOf: () => undefined, kindsCarrying: () => [] };
const PHOTO_ID = '01JB2Z3Y4X5W6V7T8S9R0QPNMK';
const payloadOf = (row: { payload: string }) =>
  parsePostPayload('public:post', row.payload) as PostPayload;

describe('the editing state', () => {
  it('rides with the words, and a new version carries its own and never the earlier one', () => {
    const post = createPost(A, { audience: [A.key], text: 'Hello', doc: 'AQID' }, lookup);
    expect(payloadOf(post).doc).toBe('AQID');
    const plain = revisePost(A, post, { text: 'Hello again' }, lookup);
    expect(payloadOf(plain).doc).toBeUndefined();
    const merged = revisePost(A, post, { text: 'Hello again', doc: 'BAUG' }, lookup);
    expect(payloadOf(merged).doc).toBe('BAUG');
  });

  it('is left off when the row would not carry both, and the words are kept', () => {
    const text = 'x'.repeat(POST_TEXT_MAX);
    const doc = 'A'.repeat(40_000);
    const row = createPost(A, { audience: [A.key], text, doc }, lookup);
    expect(payloadOf(row).text).toBe(text);
    expect(payloadOf(row).doc).toBeUndefined();
  });

  it('is refused when it is not base64, and a collaborator may not use it to change more', () => {
    expect(() => createPost(A, { audience: [A.key], text: 'Hi', doc: '<script>' }, lookup)).toThrow(
      PostRefused,
    );
    const shared = createPost(
      A,
      { audience: [A.key], text: 'Ours', collaborators: [B.key] },
      lookup,
    );
    expect(
      payloadOf(revisePost(B, shared, { text: 'Ours, with a photo', doc: 'AQID' }, lookup)),
    ).toMatchObject({ text: 'Ours, with a photo', doc: 'AQID' });
  });
});

describe('photographs in the words', () => {
  it('name the post’s own files by id, each once, and nothing else is a photograph', () => {
    const text = [
      '# Lunch',
      photoMarkdown(PHOTO_ID),
      `![a plate](attachment:${PHOTO_ID} "again")`,
      '![](https://example.org/pixel.png)',
      '![](attachment:../../etc/passwd)',
    ].join('\n\n');
    expect(attachmentRefsOf(text)).toEqual([PHOTO_ID]);
    expect(attachmentIdOf(`attachment:${PHOTO_ID}`)).toBe(PHOTO_ID);
    expect(attachmentIdOf('https://example.org/pixel.png')).toBeNull();
    expect(attachmentIdOf(`attachment:${PHOTO_ID}?x`)).toBeNull();
  });
});

describe('the words without markup', () => {
  it('reads as typed, for a card and a screen reader', () => {
    const text = [
      '## Morning walk',
      '',
      'Walked **two** rounds with _Aama_, see [the route](https://example.org).',
      '',
      photoMarkdown(PHOTO_ID),
      '',
      '- [x] shoes',
      '- [ ] water',
      '1. temple',
      '> felt fine',
      '',
      '| Day | Rounds |',
      '| --- | ---: |',
      '| Mon | 2 |',
      '',
      '```',
      'code',
      '```',
      '---',
      '~~skip~~ `rest`',
    ].join('\n');
    expect(plainTextOf(text)).toBe(
      [
        'Morning walk',
        '',
        'Walked two rounds with Aama, see the route.',
        '',
        'shoes',
        'water',
        'temple',
        'felt fine',
        '',
        'Day  Rounds',
        'Mon  2',
        '',
        'code',
        'skip rest',
      ].join('\n'),
    );
  });

  it('leaves plain text written before Markdown as it was', () => {
    expect(plainTextOf('A long walk this morning.')).toBe('A long walk this morning.');
    expect(plainTextOf('2*3 = 6 and snake_case_name')).toBe('2*3 = 6 and snake_case_name');
  });
});
