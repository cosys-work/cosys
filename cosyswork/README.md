# cosyswork

The toolkit for building peer-to-peer, local-first apps with the `@cosys` libraries and your coding
agent. It holds a catalogue of the libraries, an installer, and the skills that teach an agent to use
each one. A skill is a short [Agent Skills](https://agentskills.io) file with working examples.

## Start

For a new app:

```sh
npx cosyswork new my-app      # a small app that already pairs, syncs and leaves mail
npx cosyswork new my-app --ui # the same with screens, for a computer and a phone
```

`pnpm dlx`, `yarn dlx` and `bunx` work in place of `npx`, and the app is installed with the one you
used. With Deno, run `deno run -A npm:cosyswork new my-app`; that app is installed with npm. The app
itself runs on Node.js 22.13 or later, whichever you choose. Yarn 4 and Deno hold back packages
published in the last day, so right after a release they may ask you to wait.

In a project with a `package.json`, a `deno.json` or a `Cargo.toml`:

```sh
npx cosyswork list            # the libraries, and what each helps with
npx cosyswork add peer qr     # install them, with their skills
```

Then ask your agent for what you want: "Build a peer review app where reviewers keep their own
reports and no journal runs a server. Use the cosyswork skill."

Skills go to `.claude/skills` for Claude Code and `.agents/skills` for other agents, or to both when
the project does not show which you use. Name another folder with `--dir`.

## Commands

| Command | What it does |
| --- | --- |
| `cosyswork new <folder>` | Copies the starter app, installs it and gives your agent the skills. |
| `cosyswork new <folder> --ui` | The same with the starter that has screens, in TypeScript. |
| `cosyswork new <folder> --ui --rx` | The same with the screens in ReactiveScript, which is experimental. |
| `cosyswork list [--json]` | Shows the catalogue. |
| `cosyswork add <library...>` | Installs with your package manager and copies the skills. `--dry-run` prints the commands and runs nothing. |
| `cosyswork skills` | Copies the skills again, in the versions installed. Run it after an upgrade. |
| `cosyswork check` | Exits with 1 when a skill is missing, out of date or edited, for use in CI. |

A skill comes out of the package you installed, so it describes the version you have. On Deno it comes
from JSR. If you edit a skill, `cosyswork skills` keeps your version unless you pass `--force`.

## The libraries

<!-- catalogue:start -->

**Keep a record**

| Library | What it helps with |
| --- | --- |
| [`@cosys/record`](https://jsr.io/@cosys/record) | Shapes for an append-only record: the kinds of row an app writes, corrections, deletions, references and views. |
| [`@cosys/meta`](https://jsr.io/@cosys/meta) | Logs that merge the same way on every device, and a way to ask whether an answer needs people to coordinate. |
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
| [`@cosys/datafusion`](https://jsr.io/@cosys/datafusion) | Read-only SQL, or Substrait plans, over tables you pass in. |
| [`@cosys/parquet`](https://jsr.io/@cosys/parquet) | SQL over local Parquet files. |
| [`@cosys/arrow-flight`](https://jsr.io/@cosys/arrow-flight) | A local, read-only Arrow Flight SQL server over a folder of Parquet files. |
| [`cosys-datafusion-core`](https://crates.io/crates/cosys-datafusion-core) | The DataFusion engine as a plain Rust library. |
| [`cosys-flight-core`](https://crates.io/crates/cosys-flight-core) | The Flight SQL server as a plain Rust library. |

**Write the rest of the app**

| Library | What it helps with |
| --- | --- |
| [`@cosys/log`](https://jsr.io/@cosys/log) | Logging with a fixed list of codes and fields, so private text cannot slip into a log line. |
| [`@cosys/func`](https://jsr.io/@cosys/func) | Missing values, failures and folds as plain values, with their laws checked in code. |
| [`@cosys/graphoidal`](https://jsr.io/@cosys/graphoidal) | Graphs and hypergraphs: ordering, shortest paths, cycles and connected groups. |
| [`@cosys/patro`](https://jsr.io/@cosys/patro) | Bikram Sambat dates, the Nepali calendar: conversion, month lengths and fiscal years. |

<!-- catalogue:end -->

## Where they run

From 0.5.1 the npm copies carry compiled JavaScript with types, so they run on plain Node, Bun and Deno, in
Expo and through a bundler. Older ones are TypeScript, which plain Node refuses inside `node_modules`. A
project with only a `deno.json` gets the JSR copies.

Use version 0.5.0 or later if you install the JSR copies through npm. Before that, `@cosys/peer` got its own
copy of `@cosys/record` and sent none of your app's rows. npm 12 also refuses that route unless you pass
`--allow-remote=root`.

## The starter

[`starter`](starter) is a working app for Node 22.13 or later, with a process for each device. It keeps rows
in SQLite, connects over TCP, and leaves sealed mail on a mailbox you run. The code is copied into your
project for you to change. Its [README](starter/README.md) says what it leaves to you.

## The starter with screens

[`starter-ui`](starter-ui) is one app in two shells: Tauri 2 on a computer and NativeScript 9 on a phone. The model
and the screens are written once, in TypeScript and Solid 2. The screens use a small set of components, which
are drawn once for a page and once with the phone's own views. It keeps signed rows on the device, and does not
sync yet. Its tests use both sets of screens in the same way and compare them after every step. Its
[README](starter-ui/README.md) says how to run it and what each app needs.

## An example

[`skills/cosyswork/example`](skills/cosyswork/example) is peer review of a paper on five devices, with
local reviewers, an organization's reviewers and anyone who joins. `review.mts` is the app, and
`npx tsx run.mts` takes one paper from submission to decision and then tries to cheat.

## Licence

Apache-2.0.
