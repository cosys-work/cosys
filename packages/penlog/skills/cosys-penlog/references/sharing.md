# Share a log, and compare, narrow and freeze it

Two people share a log by `push` and `pull`. One person's devices use `sync`, which also carries the keys: see
[keys.md](https://github.com/cosys-work/cosys/blob/main/packages/penlog/skills/cosys-penlog/references/keys.md). The examples are one program over plain logs with ids written by hand.

```ts
import { PenLog, memoryEngine } from '@cosys/penlog';

const log = await PenLog.open({ engine: memoryEngine(), door: () => null });
const reading = (id: string, stamp: number, degrees: number) => ({
  id, // the hash of the content, in a real program
  concept: 'reading@1',
  author: 'ana',
  stamp,
  entity: 'sensor:1',
  refs: [],
  body: { degrees, place: 'roof' },
});
await log.append([reading('a', 1, 110), reading('b', 2, 190)]);
await log.append([reading('c', 3, 95)]);
```

## Through a server that cannot read it

```ts
import { encrypted, memoryRemote } from '@cosys/penlog';

// couchRemote({ fetch, url }) or s3Remote({ fetch, url }) in a real program.
const remote = encrypted(memoryRemote(), new Uint8Array(32).fill(7));
await log.push(remote);

const phone = await PenLog.open({ engine: memoryEngine(), door: () => null });
const { taken, place } = await phone.pull(remote);
taken; // => 3
(await phone.pull(remote, place)).taken; // => 0
```

Keep `place`, which is plain JSON, and give it to the next pull from the same source. That pull asks only for what
came since. A place that no longer fits, because either side was restored from a backup, costs a full list and misses nothing. S3 is always listed whole.

Another device can be pulled from too. Your app carries the calls between the two, and decides who may ask:

```ts
const direct = await phone.pull(log.served());
(await phone.pull(log.served(), direct.place)).taken; // => 0
```

- Look at `refused` after a `pull`. A tile is taken whole or not at all.
- `waiting` lists tiles whose records the door does not allow yet. They are asked for again when `pull` gets its `place`.
- When the grant that allows a record may still be on its way, have `door` return `NOT_YET`. An `append` then throws a `NotYetError`, and a `pull` has the tile wait.
- `push` sends no key. In a sealed log give the reader `keys(ids)` over a channel that keeps them secret, and they `accept` them.
- One log for each audience. Whoever can read the log can read all of it.
- CouchDB and S3 pass tiles on and never hold a log that an app reads from.

## Snapshots

A snapshot is a name for a point in the log. Tiles never change, so naming one copies nothing.

```ts
import { orderOf } from '@cosys/penlog';

const point = await log.snapshot('before the import');
const past = await log.asOf(point); // reads as the log did, whatever is written or cut later
await past.scan({ concepts: ['reading@1'] });

const theirs = await phone.asOf(await phone.point());
orderOf(await past.ids(), await theirs.ids()); // 'same', 'contains', 'within' or 'apart'
```

A point belongs to one device. Two devices' snapshots are compared by which contains the other, and they stand
apart when each has something the other lacks. In a sealed log a snapshot is read with the keys held now, so a
redaction closes it too.

### Comparing large sets

`orderOf` needs both sets in one place. For sets too large to send, ask the other device instead:

```ts
import { differenceOfLargeSets, LargeSet, orderOfLargeSets } from '@cosys/penlog';

const mine = LargeSet.of(await past.ids());
const other = LargeSet.of(await theirs.ids()); // on the other device, reached through your app
await orderOfLargeSets(mine, other); // 'same', 'contains', 'within' or 'apart'
const { mine: onlyMine, theirs: onlyTheirs } = await differenceOfLargeSets(mine, other);
```

One hash shows that two sets are the same. When much differs, Bloom filters find most of it in one exchange, and hashes
over ranges of ids then find exactly the rest. Of two sets of 100,000 ids, which are 6.7 MB as a list, one difference costs
27 KB, a hundred cost 324 KB, and 10,000 on each side cost 1.4 MB. When nearly everything differs it saves nothing.

## Taking only some

A log takes everything unless it is given an interest. A record is taken when any one name in it fits: its concept, its
entity, or an id that one of its refs points at.

```ts
const some = await PenLog.open({
  engine: memoryEngine(),
  door: () => null,
  interest: { concepts: ['reading@1'] },
});
const got = await some.pull(log.served());
got.lacks; // => null
```

`lacks` names what this log takes and the source does not, so an empty answer is not mistaken for "there is none". It is
absent for a mailbox, which cannot say. Interests are ordered by containment: `covers(a, b)` says whether one takes all
that the other takes, and `joined(a, b)` is the least that contains both. A `place` stays good for a narrower interest. After a wider
one the next pull lists the source whole once.

- A tile comes whole, so a log may hold more than it asked for.
- Another log sends only the tiles that fit. From a mailbox every new tile is downloaded once to look inside.
- A sealed log cannot ask by entity, which is sealed. It always takes the records of keys, so an erasure reaches it. Someone who
  redacts a record moves only what they hold, so give them an interest in whatever is made from it.
- An interest tells whoever is asked what this device looks for.

## Files

A file is cut into pieces of 1 MiB. Each is encrypted and kept beside the log, and what opens them goes into a
record's body.

```ts
import { enginePieces, fileBytes, filesIn, putFile, sendFile } from '@cosys/penlog';

const here = enginePieces(memoryEngine()); // or over the log's own engine
const box = memoryRemote(); // a database or prefix of its own, never the one with the tiles

const picture = await putFile(here, new Uint8Array([137, 80, 78, 71]), 'image/png');
await log.append([
  { ...reading('photo', 7, 0), concept: 'photo@1', body: { of: 'the roof', file: picture } },
]);
await sendFile(here, box, picture); // => { sent: 1 }

const [photo] = await log.scan({ concepts: ['photo@1'] });
const [found] = filesIn(photo?.body);
if (found) await fileBytes([here, box], found, { start: 1, end: 4 }); // the first place that has it
```

`readFile` gives a file a piece at a time, and `keep: true` keeps here what came from elsewhere. Pieces are fetched
only when they are read. Write the record in a sealed log: its body holds the file's key, so redacting the
record makes the file unreadable. In a plain log whoever has the log can open it. A caption, a transcript or a
small picture is a record of its own, with a `made-from` ref to the file's record.

The pieces themselves stay where they are after a redaction, as bytes nobody can open. An engine never deletes, so
give `putFile` a store of your own when files must be cleared to save space.

- Wait for `putFile` or `putBlock` before you append the record that names it. Never show or log its `fileKey`.
- Hold a new remote to `remoteLaws` and a new engine to `engineLaws`, from `@cosys/penlog/testing`.

More: [share](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#share), [files](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#files), [engines](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#engines).
