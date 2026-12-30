# cosys-penlog

PenLog is an append-only database. A record is signed by its author, encrypted under a key of its own, and added once. Two logs merge by set union, in any order and as often as you like. To redact a record, its owner signs a record that gives the key to nobody, and every device that receives it destroys the key.

This crate reads and writes the same files as [`@cosys/penlog`](https://www.npmjs.com/package/@cosys/penlog), and both are held to the same test vectors.

```toml
[dependencies]
cosys-penlog = { version = "0.1", features = ["sqlcipher"] }
```

- `Log` has one way in, and a door of yours that judges every record before it is written.
- `Log::in_folder` opens an encrypted log and its vault of keys in a folder.
- `log.sync` brings one person's devices level through a CouchDB or S3 mailbox that cannot read them.
- `Graph` answers which records lead to which.

| Feature     | What it adds                                                          |
| ----------- | --------------------------------------------------------------------- |
| `sqlcipher` | SQLite with encrypted files. Without it, your build chooses a SQLite. |
| `rocksdb`   | RocksDB, under a layer that leaves only ciphertext on the disk.       |
| `postgres`  | A Postgres on the same computer, under that layer too.                |
| `typeql`    | Questions in TypeQL over a log, without TypeDB.                       |

A stolen signing key can redact what it owns, and a log cannot tell by itself which records came before the theft. Settle how your app handles that before you keep health or other sensitive records in it.

The [TypeScript package's README](https://github.com/cosys-work/cosys/tree/main/packages/penlog) explains the records, the door, redaction and the kinds of answer in more detail.

Licensed under Apache-2.0. The optional `typeql` dependency is under MPL-2.0.
