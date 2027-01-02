# 5. Where it is kept

A database has two stores. The **engine** holds the records and is only ever added to. The **vault** holds a key for each record, and is the one place where
something is destroyed.

`openFolder` sets up both in a folder. Everywhere else, `InQ.open` takes them from you:

```ts
import { generateSigningKey, randomBytes } from '@cosys/crypto';
import {
  encryptedEngine,
  encryptedVault,
  engineSql,
  InQ,
  kind,
  kindsOf,
  memoryEngine,
  records,
  signerOf,
  sqlEngine,
  sqlVault,
  vaultSql,
  type SqlRunner,
} from '@cosys/inq';
import Database from 'better-sqlite3';
import { z } from 'zod';

const Note = kind('note@1', {
  body: z.object({ text: z.string() }),
  samples: [{ text: 'a' }, { text: 1 }],
});

/** Runs the statements of InQ on a connection that nothing else uses. */
const runOn = (file: Database.Database): SqlRunner => {
  return async (text, params) => {
    const s = file.prepare(text);
    if (s.reader) return s.all(...params) as Record<string, unknown>[];
    s.run(...params);
    return [];
  };
};
const file = new Database(':memory:'); // 'notes.db'
file.pragma('synchronous = full'); // a saved record survives a power cut
for (const statement of engineSql('sqlite')) file.exec(statement);
const keys = new Database(':memory:'); // 'vault.db', a file of its own
for (const statement of vaultSql()) keys.exec(statement); // on every connection

const [forLog, forVault] = [randomBytes(32), randomBytes(32)]; // from the keystore
const signer = signerOf(generateSigningKey());
const engine = await encryptedEngine({
  under: sqlEngine({ dialect: 'sqlite', run: runOn(file) }),
  key: forLog,
});
const db = await InQ.open({
  engine,
  vault: encryptedVault({ under: sqlVault({ run: runOn(keys) }), key: forVault }),
  signer,
  door: (r) => (r.author === signer.author ? null : 'only its owner writes here'),
  ...kindsOf([Note]),
});
await records(db, Note).add({ entity: 'n:1', body: { text: 'kept' } });
(await records(db, Note).latest('n:1')).value?.body.text; // => 'kept'
```

## Choose an engine

| Where          | Engine                                                                     |
| -------------- | -------------------------------------------------------------------------- |
| Node, one line | `openFolder(folder, …)`, over the SQLite that comes with Node              |
| a phone        | `sqlEngine({ dialect: 'sqlite', run })` over the phone's SQLite            |
| a desktop app  | `openFolder`, or `kvEngine` over RocksDB                                   |
| a server       | `pgEngine({ run })`, with Postgres                                         |
| analysis       | `sqlEngine({ dialect: 'duckdb', run })`                                    |
| tests          | `memoryEngine()` and `memoryVault()`, which are gone when the program ends |

You bring the driver, and hand over a function that runs one statement. Run the statements of `engineSql(dialect)` once to make the table. In SQLite and Postgres the table then
refuses changes from any program.

Postgres, with the `pg` package:

```js
import pg from 'pg';
import { engineSql, pgEngine } from '@cosys/inq';

const pool = new pg.Pool({ connectionString });
for (const statement of engineSql('postgres')) await pool.query(statement);
const engine = pgEngine({
  run: async (text, params) => (await pool.query({ text, values: [...params] })).rows,
});
```

Leave `synchronous_commit` on, or a saved record can be lost with the power.

RocksDB, or any other store that keeps its keys in order, with `kvEngine`:

```js
const engine = kvEngine({
  getMany: async (keys) => db.getManyBinary(keys), // null or undefined for one that is not there
  async *entries({ gte, lt }) {
    for (const { key, value } of db.getRange({ start: gte, end: lt })) yield [key, value];
  },
  putAll: async (entries) => {
    await db.transaction(async (t) => {
      for (const [k, v] of entries) t.putSync(k, Buffer.from(v.buffer, v.byteOffset, v.byteLength));
    });
    await db.syncWal(); // on the disk before it returns
  },
});
```

## Encrypt it

Bodies and entities are always encrypted in a database with a vault. What lies open in the engine is who wrote when, of which concept, and what points at what.
`encryptedEngine` hides that as well, over any engine. Whoever takes the disk then sees how many entries there are, their sizes in steps of 64 bytes, and which
keys begin alike.

Keep both keys in the system's keystore. An engine refuses a key that is not its own, and there is no way around a lost one but [a backup](07-forgetting.md#back-up).

## The vault

- Keep it in a file of its own. The engine's file refuses a delete, and the vault has to delete.
- **Never copy it into a backup that keeps old versions.** An old copy brings back what was forgotten. Use `Backup`.
- Encrypt it, with SQLCipher or `encryptedVault`.

## Open quickly

Without `copies`, each start opens the records again as they are asked for. With it, tiles that were opened are kept, encrypted, in a second store on the same device:

```ts
const quick = await InQ.open({
  engine: memoryEngine(),
  vault: sqlVault({ run: runOn(keys) }),
  copies: memoryEngine(), // a second file, and never the engine of the records
  memory: 32 * 1024 * 1024, // how many bytes to keep in memory; 64 MB when left out
  signer,
  door: () => null,
  ...kindsOf([Note]),
});
while (await quick.warm()); // when the app is idle
```

`warm` opens one tile for each call and says whether there may be more. Call it after installing, restoring or a large pull, and stop whenever you like. The store
for `copies` takes about as much room as the records, can be deleted at any time, and belongs in no backup.

Many small writes leave many small tiles. `db.cut('note@1')` packs those of one concept. It erases nothing, so it takes more disk and makes reading quicker.

## Several programs on one device

A window and a helper in the background can open the same database, with the same engine and vault. Each reads what the others wrote, and nothing that one of them forgot.

- Each read looks first whether another program wrote. `onChange` tells of it at the next read, and not before.
- Give them the same store for `copies` too.
- RocksDB lets one process open a store at a time. SQLite and Postgres let many.
- Databases on two devices are never the same files. They [share](06-sharing.md).

## Move to another engine

```ts
import { copyStore } from '@cosys/inq';

const next = await encryptedEngine({ under: memoryEngine(), key: randomBytes(32) }); // the new one
(await copyStore(engine, next)).copied > 0; // => true
```

Stop writing first, copy, and open on the new engine. Cut short, it can be called again. The vault stays where it is. Copy between the encrypted engines, as here, and never between the
stores under them: `copyStore` finds nothing in a store that it cannot read, and says that it copied 0.

## Without a vault

`InQ.open({ engine, door })` keeps records as they are given, neither encrypted nor signed, and **nothing in it can ever be forgotten**. `records`, `sync` and backups need a vault.
Use it for data that is public and about nobody.
