# When something is wrong

Ask the log first. `await log.explain(id)` gives `state`, and `says` in words.

```ts
import { generateSigningKey } from '@cosys/crypto';
import { kind, kindsOf, memoryEngine, memoryVault, PenLog, records, signerOf } from '@cosys/penlog';
import { z } from 'zod';

const Note = kind('note@1', { body: z.object({ text: z.string() }), samples: [{ text: 'a' }, {}] });
const open = () =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(generateSigningKey()),
    door: () => null,
    ...kindsOf([Note]),
  });
const [hers, his] = [await open(), await open()];
const [id = ''] = await hers.append([Note.draft({ entity: 'list', stamp: 1, body: { text: 'milk' } })]);
(await his.explain(id)).state; // => 'unknown'
await his.pull(hers.served());
(await his.explain(id)).state; // => 'sealed'
await his.accept(await hers.keys([id]));
(await records(his, Note).latest('list')).value?.body.text; // => 'milk'
```

| `state`    | What happened, and what to do                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| `open`     | It can be read. Look at the query, or at a `current` or `asOf` in it.                                           |
| `sealed`   | Its key has not come. `push` and `pull` carry no keys: use `keys` and `accept`, or `sync`.                      |
| `awaited`  | Something here points at it. Pull from whoever wrote that.                                                      |
| `waiting`  | The door does not allow it yet: an unknown concept, a group not heard of, or a stolen key. Pull again with the `place`. |
| `unsigned` | A commitment whose signature is on its way. Pull.                                                               |
| `moved`    | It belongs to somebody else. Only `handover` and `accept` open it again.                                        |
| `redacted` | It was erased, and it says by whom and when. Only a backup from before has its key.                             |
| `invalid`  | It does not fit its kind here. A kind was changed in place, or its author runs another version.                 |
| `refused`  | The door or the kind turned it away. The reason is in `says`.                                                   |
| `unknown`  | It was never here, or the id is wrong.                                                                          |

## What an app sees, and why

| You see                                                    | Look at                                                                                                     |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| a `PenError` that no vault was given                       | The store holds a sealed log. Open it with its vault. `vault: null` is for a relay that only passes it on.   |
| `append` refuses a field                                   | The schema does not know it. Add it in a kind of a new version, or set `dropsUnknown`.                       |
| `append` refuses an author                                 | `door`, and whether the record names its epoch: `refs: inEpoch(groups.now(id))`.                             |
| a `NotYetError`                                            | The `door` gave `NOT_YET`, so the grant has not come. Pull, and append again.                                |
| a pull takes nothing                                       | `refused` and `waiting` of its answer, and `lacks` when the log has an `interest`.                           |
| a `deferral` from `sql.ask`                                | A later record could change the answer. Ask with `asHeld: true`, or `under` a close.                         |
| two latest versions                                        | `others`. Two people replaced one version apart. The next `replace` settles it.                              |
| a total that is too high                                   | The same event was saved as two records. Give each event one.                                                |
| `standing: 'waits'` from `sync`                            | No other device has handed this one the key. Open one that belongs, and sync it.                             |
| a start that takes long                                    | `copies`, and `while (await log.warm());` when the app is idle.                                              |
| a first pull that takes long                               | `nativeCheck`, the platform's own check of signatures. It is several times faster.                           |
| a first search that takes long                             | Its lists are made then. For a screen that searches, use `VersionedTables`.                                  |
| a file that grows fast                                     | Many records saved one at a time. Save many at once, call `cut` now and then, and save signals as stretches. |
| an older device that cannot read a tile                    | It is on a version before the feature. Update every device before you use diffs, `plain` or a stolen key's report. |

`log.verify()` reads everything held and checks it again, for when something else could have written to the store.

More: [limits](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#limits), [the table of states](https://github.com/cosys-work/cosys/blob/main/packages/penlog/README.md#open-a-folder-and-use-it).
