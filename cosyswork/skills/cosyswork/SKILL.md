---
name: cosyswork
description: Build a peer-to-peer, local-first app with the @cosys libraries. Use when starting such an app, choosing which @cosys library or Rust crate fits a need, putting several of them together, adding sync, sharing or offline delivery, or when rows do not arrive on another device.
---

# cosyswork

Each person's device keeps the whole record. Devices exchange rows over encrypted sessions, or through
a mailbox that cannot read them. This skill says which library does what and how they fit;
each library has a skill of its own with the details.

## Choose a library

<!-- catalogue:start -->

**Keep a record**

| Library | What it helps with |
| --- | --- |
| [`@cosys/record`](https://jsr.io/@cosys/record) | Shapes for an append-only record: the kinds of row an app writes, corrections, deletions, references and views. |
| [`@cosys/meta`](https://jsr.io/@cosys/meta) | Logs that merge the same way on every device, and a way to ask whether an answer needs people to coordinate. |
| [`@cosys/penlog`](https://jsr.io/@cosys/penlog) | A database of signed, encrypted records that can be redacted and merged in any order, on SQLite, Postgres, RocksDB or DuckDB. |
| [`@cosys/prismql`](https://jsr.io/@cosys/prismql) | Questions and writes over such a log with Prisma's operation names, as typed JSON, and the latest version of a record as it changes. |
| [`@cosys/cbor`](https://jsr.io/@cosys/cbor) | Deterministic CBOR, so two devices that agree on a value agree on the bytes they hash and sign. |
| [`@cosys/macer`](https://jsr.io/@cosys/macer) | Record types and codecs generated from a Lean specification, with validity checks and JSON. |

**Connect people and devices**

| Library | What it helps with |
| --- | --- |
| [`@cosys/crypto`](https://jsr.io/@cosys/crypto) | Hashing, signing, encryption, passphrase keys, PIN checks and sortable ids. |
| [`@cosys/peer`](https://jsr.io/@cosys/peer) | Pairing, encrypted sync, mail for a device that is offline, sharing, and taking a share back. |
| [`@cosys/mailbox`](https://jsr.io/@cosys/mailbox) | The mailbox server for `@cosys/peer`, which you host beside CouchDB. It cannot read the mail it holds. |
| [`@cosys/qr`](https://jsr.io/@cosys/qr) | QR codes as a grid you draw yourself, for showing a pairing invite. |
| [`@cosys/posts`](https://jsr.io/@cosys/posts) | Posts, replies, reactions and votes addressed to a circle of people. |
| [`piroh`](https://crates.io/crates/piroh) | The direct connection between two devices, over iroh, through the one relay you name. |
| [`prelay`](https://crates.io/crates/prelay) | The relay server two devices meet at, which admits only your own app's builds. |

**Open the edges**

| Library | What it helps with |
| --- | --- |
| [`@cosys/bridge`](https://jsr.io/@cosys/bridge) | A server that turns items from another system, such as FHIR or CSV, into signed rows for one person. |
| [`@cosys/plugins`](https://jsr.io/@cosys/plugins) | A host for WebAssembly plugins that may reach only what their manifest grants. |
| [`cosys-plugin-media`](https://crates.io/crates/cosys-plugin-media) | A plugin that checks a sound or video file and describes it: length, codec, size. |
| [`cosys-plugin-pdf`](https://crates.io/crates/cosys-plugin-pdf) | A plugin that reads the text of each page of a PDF. |

**Query data on the device**

| Library | What it helps with |
| --- | --- |
| [`@cosys/datafusion`](https://jsr.io/@cosys/datafusion) | Read-only SQL, or Substrait plans, over tables you pass in or hand over once and ask many times. |
| [`@cosys/parquet`](https://jsr.io/@cosys/parquet) | Rows from local Parquet files, taking only the columns and rows you name. |
| [`@cosys/arrow-flight`](https://jsr.io/@cosys/arrow-flight) | A local, read-only Arrow Flight SQL server over a folder of Parquet files. |
| [`cosys-datafusion-core`](https://crates.io/crates/cosys-datafusion-core) | The DataFusion engine as a plain Rust library. |
| [`cosys-flight-core`](https://crates.io/crates/cosys-flight-core) | The Flight SQL server as a plain Rust library. |

**Write the rest of the app**

| Library | What it helps with |
| --- | --- |
| [`@cosys/log`](https://jsr.io/@cosys/log) | Logging with a fixed list of codes and fields, so private text cannot slip into a log line. |
| [`@cosys/models`](https://jsr.io/@cosys/models) | The models a device can run itself: sizes, digests, and a download that is checked and carries on. |
| [`@cosys/func`](https://jsr.io/@cosys/func) | Missing values, failures and folds as plain values, with their laws checked in code. |
| [`@cosys/graphoidal`](https://jsr.io/@cosys/graphoidal) | Graphs and hypergraphs: ordering, shortest paths, cycles and connected groups. |
| [`@cosys/patro`](https://jsr.io/@cosys/patro) | Bikram Sambat dates, the Nepali calendar: conversion, month lengths and fiscal years. |

<!-- catalogue:end -->

Add what you need, and its skill, with `npx cosyswork add peer qr`. Read the library's skill before
you write code against it.

When a repository's checks are slow, `npx cosyswork cache` runs the steps of its check script side by side with Nx
and skips those whose files have not changed. The package's README says which steps need `reads` or `uncached`.

## Start from the starter

For a new app on Node, run `npx cosyswork new my-app`. It has every step below already working, over
SQLite, TCP and a mailbox on disk, with tests. Change `src/app.ts` first, keep `npm test` passing, and
read its README for what it leaves to the app.

For an app with screens, on a computer and a phone, run `npx cosyswork new my-app --ui`. A Tauri and
a NativeScript app share one model and one set of screens. They pair, sync over the local network or a relay
of your own, and leave sealed mail there. Change `packages/model/src/app.ts` first, then the screens, then
`plain` in `test/devices.ts`, which every kind of screen is held to. Add `--rx` only when the person asks for
ReactiveScript: it is experimental, and the starter pins its version.

In an existing project, or for a phone or a browser, copy
what fits from its `src/cosy` and replace the store and the connection.

## Build in this order

1. **Rows.** List what the app writes and register each kind with `@cosys/record`. Decide now which
   ones may leave the device.
2. **Storage.** Implement `PeerStore` from `@cosys/peer` over the app's database. `applyRows` inserts
   a row when its id is new and never updates one. `createMemoryStore` does for tests.
3. **Identity and pairing.** Make a seed once, keep it in secure storage, and use the public key as the
   device id. Pair with an invite shown by `@cosys/qr`, or over a connection with `dialPairing` and
   `answerPairing` from `@cosys/peer`. Two people compare the code before either device trusts the
   other.
4. **Sharing.** Write a grant, and take the view for each session from the grants.
5. **Sync.** Test with `createLoopbackNetwork`, then give `runSession` a real transport. Always pass
   `admit`.
6. **Offline mail.** Seal for the mailbox. Apply what arrives, then purge it.

The [example](example/run.mts) does all of this but the storage, on five devices: peer review of a paper by local
reviewers, an organization's reviewers and anyone who joins. [review.mts](example/review.mts) is the app
and run.mts is a scenario over in-memory parts, with attempts to cheat at the end. Run it first, then
replace one in-memory part at a time.

## What the app must bring

- **A database** behind `PeerStore`, and the screens.
- **A transport.** `createIrohTransport` takes a native binding of the `piroh` crate. For anything else,
  such as TCP or a browser, write a `PeerTransport`. The key a caller claims is enough for `remoteKey`,
  because the handshake proves it.
- **A relay**, which `prelay` is, for devices that cannot see each other.
- **A mailbox** for delivery while offline: the starter's `mailbox.ts` on a computer that stays on, or
  `@cosys/mailbox` beside CouchDB for a larger app. The two speak different protocols: reach the second
  through `createCouchMailbox` and `createProvisioningClient` in `@cosys/peer`.
  The other device must send its `addressOf` first; nobody else can make it.

Tell the person which of these the plan needs before you start. Never point an app at a public relay
or a server they did not name.

## Two mistakes that lose or forge data

A sync that makes either of these still reports `complete`.

- **Rows are not signed one by one.** The session proves which device is connected, and a changed app can
  still send a row that names someone else as its author. `runSession` requires an `admit` that says
  which rows may land; filter mail in the same way. If people send only their own rows, use
  `admitDevices([peerKey])`. `admitAny` is for tests. If they pass on each other's, sign every row and check it with `verifySignature`, as `write` and
  `isGenuine` do in the example.
- **A device's ids must only move forward.** A peer asks for rows after the last id it holds, so a row
  written after the clock steps back never leaves. Make each id with
  `ulid(nextRowTime({ now, own, others }))`, where `nextRowTime` is from `@cosys/record/timeline` and the
  other two are the latest ids held from this device and from the rest. When `SyncResult.behind` names a
  log, this side is short of rows from it: pass its id in `askWhole` at the next session.

## Rules

- Never update or delete a stored row. A correction supersedes the old row and a deletion is a
  tombstone.
- Let a row be replaced only by its own author, and check that when you read. Anyone can write a
  `supersedesId`.
- Work out who someone is when you read, from the rows held. The row that vouches for a person may
  arrive after what they wrote.
- Nobody can see that a row is missing. For "all reports are in", have someone with the standing to say
  so sign a row that names what they read.
- Pass on all of a person's rows or none. Whoever passes them on can hold one back, and `behind` does not
  show it, because it counts what the sender chose to send.
- When two people correct one row apart, both corrections stand. Show both and let a person choose.
- A row of an unregistered kind is refused or stays home. When rows do not arrive, check this first:
  the kind is registered with `travels: true`, on both devices, before the session starts.
- `viewForState` gives `null` when nothing was granted. Pass it on as the `view`: nothing is sent, and rows
  still arrive.
- Import `@cosys/crypto` for every hash, key and id. Never log or send a seed.
- Install every `@cosys` package from the same registry: npm for Node, Bun and Expo, JSR for Deno. Their
  versions can differ, but keep one copy of `@cosys/crypto` and one of `@cosys/record`: update all the
  packages together when either changes, and check with `npm ls @cosys/crypto @cosys/record`. Before 0.5.0, two
  copies of `@cosys/record` did not share the kinds an app registered, and its rows did not travel.
- Use 0.5.1 or later on plain Node. Older npm copies are TypeScript, which Node refuses inside
  `node_modules`.
