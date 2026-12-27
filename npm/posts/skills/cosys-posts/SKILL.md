---
name: cosys-posts
description: Write, route and read posts, replies, reactions and votes with @cosys/posts. Use when a person shares a post with a circle, when deciding who receives it, whether an arriving post may be kept, or how a feed and vote counts are read.
---

# @cosys/posts

A post is a row addressed to people or to circles, by key. This package makes the rows, decides who
gets them and refuses the ones that may not land. Signing and storing are the app's.

## Write

Everything that writes takes a lookup, so a post can cite only posts this device holds.

```ts
import { createPost, createVote, revisePost } from '@cosys/posts/create';
import type { PostLookup } from '@cosys/posts/gate';
import type { SyncEntry } from '@cosys/record/row';

const store = new Map<string, SyncEntry>();
const lookup: PostLookup = {
  kindOf: (id) => store.get(id)?.kind, // undefined when the store has no such row
  kindsCarrying: () => [], // the kinds of the rows that carry this file, by its sha256
};
const keep = (row: SyncEntry): SyncEntry => {
  store.set(row.id, row);
  return row;
};

const asha = { key: 'a'.repeat(64), deviceId: 'asha-phone' };
const bina = { key: 'b'.repeat(64), deviceId: 'bina-phone' };
const family = 'c'.repeat(64);

const post = keep(
  createPost(asha, { audience: [family], text: 'Walked to the market.', views: 'author' }, lookup),
);
const reply = keep(
  createPost(bina, { audience: [family], text: 'With Buwa?', replyTo: post.id }, lookup),
);
createPost(bina, { audience: [family], text: 'Hm', replyTo: '01K5RJ4Z9P8Q7M6N5T4V3W2X1Y' }, lookup); // throws PostRefused
```

`PostRefused.problems` says why. A revision is a new row, and the first version stays:

```ts
const edited = keep(revisePost(asha, post, { text: 'Walked to the market with Buwa.' }, lookup));
edited.supersedesId === post.id; // => true
```

## Count votes

```ts
import { tallyOf } from '@cosys/posts/tally';

const votes = [
  createVote(bina, { post, vote: 'down' }, lookup),
  createVote(bina, { post, vote: 'up' }, lookup), // each person's latest vote counts
];
tallyOf(post.id, votes, bina.key); // => { up: 1, down: 0, mine: 'up' }
```

## Decide whether an arriving post is kept

```ts
import { postArrivalRefusal } from '@cosys/posts/landing';

const arrival = {
  self: asha.key,
  cohorts: new Map([[family, new Set([asha.key, bina.key])]]),
  lookup,
  attachments: [],
};
postArrivalRefusal(reply, { ...arrival, sender: bina.key }); // => null
postArrivalRefusal(reply, { ...arrival, sender: 'e'.repeat(64) }) === null; // => false
```

## Read files out of the words

```ts
import { attachmentIdOf, attachmentRefsOf, plainTextOf } from '@cosys/posts/markdown';

const text = 'The **market**\n\n![](attachment:01JB2Z3Y4X5W6V7T8S9R0QPNMK)';
attachmentRefsOf(text); // => ['01JB2Z3Y4X5W6V7T8S9R0QPNMK']
attachmentIdOf('https://example.org/a.png'); // => null
plainTextOf(text).startsWith('The market'); // => true
```

## Rules

- Import by subpath. There is no root import.
- Send posts through `audienceRoute` in `audience`. Never pick receivers in the app.
- Check `postArrivalRefusal` before storing a post from someone else.
- Decide a file's type with `postContentOf` in `formats`, from its bytes, never from its name.
- Never fetch an image address that is not `attachment:`.
- A post never cites or carries a row outside the `public:` kinds.
- Retract a post with a tombstone. Never delete the row.

More: [README](../../README.md).
