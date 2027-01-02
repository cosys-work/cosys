# @cosys/mailbox

The server side of the mailbox in [`@cosys/peer`](https://jsr.io/@cosys/peer). It lets a device leave sealed mail for one that is switched off, and keeps the mail in CouchDB. Neither this service nor CouchDB can read what is left.

The service itself is small. It checks a signature for every request, keeps the signed record each person publishes about who may write to them, and gives out tokens that open one mailbox, in one direction, for five minutes. There are no accounts and no passwords. It has no dependencies.

## Run it

You need CouchDB 3.5 and an ES256 key. Make the key:

```sh
openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt -out mailbox-key.pem
openssl ec -in mailbox-key.pem -pubout -out mailbox-pub.pem
```

Give CouchDB the public half in a file under `local.d`, such as `/opt/couchdb/etc/local.d/mailbox.ini`. The key goes on one line, with `\n` written out where the PEM has a line break:

```ini
[chttpd]
authentication_handlers = {chttpd_auth, jwt_authentication_handler}, {chttpd_auth, cookie_authentication_handler}, {chttpd_auth, default_authentication_handler}

[jwt_auth]
required_claims = exp

[jwt_keys]
ec:mailbox = -----BEGIN PUBLIC KEY-----\nMFkw...\n-----END PUBLIC KEY-----\n
```

It has to be a file, because CouchDB refuses the key through its HTTP settings. The name starts with `ec:`, and with any other CouchDB answers "Unknown kid". Then start the service:

```sh
MAILBOX_COUCH_URL=http://127.0.0.1:5984 \
MAILBOX_COUCH_AUTH=admin:password \
MAILBOX_SIGNING_KEY=mailbox-key.pem \
npx @cosys/mailbox
```

On Deno, with the same settings: `deno run -A jsr:@cosys/mailbox/main`.

Bound a document's size too, in the same settings. CouchDB lets a depositor write `_local/` documents without asking the mailbox's rules, and takes 8 MB in each by default. The service itself stores nothing over about 1 MB:

```ini
[couchdb]
max_document_size = 1200000
```

Put both behind HTTPS. Devices talk to this service for tokens and records, and to CouchDB for the mail.

| variable                  | what it is                                              | default   |
| ------------------------- | ------------------------------------------------------- | --------- |
| `MAILBOX_COUCH_URL`       | CouchDB, as the service reaches it                      | required  |
| `MAILBOX_COUCH_AUTH`      | its administrator, `user:password`                      | required  |
| `MAILBOX_SIGNING_KEY`     | path to the ES256 private key                           | required  |
| `MAILBOX_KEY_ID`          | the name after `ec:` in CouchDB's settings              | `mailbox` |
| `MAILBOX_PORT`            | the port to listen on                                   | `8787`    |
| `MAILBOX_CORS_ORIGINS`    | web origins a browser may call from, comma-separated    | none      |
| `MAILBOX_TRUSTED_PROXIES` | addresses or ranges whose `X-Forwarded-For` is believed | none      |
| `MAILBOX_SWEEP_HOURS`     | hours between sweeps of uncollected mail, `0` for none  | `6`       |

Set `MAILBOX_TRUSTED_PROXIES` when a proxy is in front. Without it every caller has the proxy's address, and they share one daily limit of 200 new mailboxes.

## Use it from a device

```ts
import { createCouchMailbox, createDirectoryClient, createProvisioningClient } from '@cosys/peer';

const service = 'https://mailbox.example';
const provisioning = createProvisioningClient({ server: service });
const directory = createDirectoryClient({ server: service });
// `createCouchMailbox` takes a token source from `provisioning`. See the @cosys/peer README.
```

## What it learns

It cannot read mail. It does learn who writes to whom and when, how much, and each caller's address. Mail nobody collects is removed after about 30 days.

For a coding agent: [`skills/cosys-mailbox/SKILL.md`](skills/cosys-mailbox/SKILL.md).

## Add to it

`createMailboxService({ ..., extend })` gives your code the service's database access, challenges and limits. `extend` returns routes of your own (`answer`), a rule on who may have a mailbox made (`refuseMailbox`), and what to keep beside a person's record (`besideRecord`).

## The cosys packages

<!-- cosys-packages:start (edit the root README, then node scripts/check-readmes.mjs --write) -->

| Package               | What it is                                                                                                                                                                                                                                     | JSR                                       | npm                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| `@cosys/crypto`       | Primitives over `@noble`, pinned to exact versions: hashing, signing, ciphers, key agreement, a PIN verifier, base64 and ULIDs.                                                                                                                | [jsr](https://jsr.io/@cosys/crypto)       | [npm](https://www.npmjs.com/package/@cosys/crypto)       |
| `@cosys/record`       | The substrate of an append-only record: timestamps, references and tombstones, signed rows, the registries of kinds, roles and claims, and views.                                                                                              | [jsr](https://jsr.io/@cosys/record)       | [npm](https://www.npmjs.com/package/@cosys/record)       |
| `@cosys/log`          | A typed logger: a closed code catalogue, primitive fields only, a buffered queue that never blocks, a sink the app supplies, and crash capture.                                                                                                | [jsr](https://jsr.io/@cosys/log)          | [npm](https://www.npmjs.com/package/@cosys/log)          |
| `@cosys/qr`           | A QR code encoder with no dependencies: byte mode at level M, versions 1 to 20. It returns the matrix; drawing is yours.                                                                                                                       | [jsr](https://jsr.io/@cosys/qr)           | [npm](https://www.npmjs.com/package/@cosys/qr)           |
| `@cosys/models`       | Models that run on a person's own device: which files to download, their sizes and digests, and the rules of the download. It names no host, opens no connection and runs no model. | [jsr](https://jsr.io/@cosys/models) | [npm](https://www.npmjs.com/package/@cosys/models) |
| `@cosys/peer`         | Sync between devices: identity, pairing, an encrypted wire, a mailbox for delivery while offline, grants, revocation, and erasure with signed receipts.                                                                                        | [jsr](https://jsr.io/@cosys/peer)         | [npm](https://www.npmjs.com/package/@cosys/peer)         |
| `@cosys/mailbox`      | The server side of that mailbox: signed sign-in, five-minute CouchDB tokens that open one mailbox in one direction, and the directory of signed records. It cannot read the mail. No dependencies.                                             | [jsr](https://jsr.io/@cosys/mailbox)      | [npm](https://www.npmjs.com/package/@cosys/mailbox)      |
| `@cosys/piroh`        | Direct, encrypted connections between two devices in Node.js, Bun and Deno, for `@cosys/peer`: they meet through one relay you name and talk directly when their networks allow it. A native addon, installed for you on the common platforms. | [jsr](https://jsr.io/@cosys/piroh)        | [npm](https://www.npmjs.com/package/@cosys/piroh)        |
| `@cosys/posts`        | Posts, reactions, reshares, votes and views as signed rows addressed to an audience.                                                                                                                                                           | [jsr](https://jsr.io/@cosys/posts)        | [npm](https://www.npmjs.com/package/@cosys/posts)        |
| `@cosys/bridge`       | Connects a foreign protocol to the peer network: an inbox, a codec to signed rows that each name their origin, and an outbox. Runs on a server.                                                                                                | [jsr](https://jsr.io/@cosys/bridge)       | [npm](https://www.npmjs.com/package/@cosys/bridge)       |
| `@cosys/plugins`      | A host for WebAssembly plugins: a module runs only if its SHA-256 is the one its manifest pins and it imports only the host functions its manifest grants, one event at a time.                                                                | [jsr](https://jsr.io/@cosys/plugins)      | [npm](https://www.npmjs.com/package/@cosys/plugins)      |
| `@cosys/patro`        | Bikram Sambat dates with no dependencies: AD to BS and back for BS 1970 to 2090, month and year lengths, the fiscal year, and month names in English and Nepali.                                                                               | [jsr](https://jsr.io/@cosys/patro)        | [npm](https://www.npmjs.com/package/@cosys/patro)        |
| `@cosys/meta`         | An SDK for MACER records: records by level, a log that is only ever appended to, merges, models, views, seals and time, with its laws as seeded property tests. No dependencies.                                                               | [jsr](https://jsr.io/@cosys/meta)         | [npm](https://www.npmjs.com/package/@cosys/meta)         |
| `@cosys/cbor`         | Deterministic CBOR, from CBOR.js carried inside the package under its MIT licence, with types for the part the codecs use.                                                                                                                     | [jsr](https://jsr.io/@cosys/cbor)         | [npm](https://www.npmjs.com/package/@cosys/cbor)         |
| `@cosys/prismql`      | Prisma's operations over append-only records, as typed JSON: each is access-checked, and each says whether its answer is settled or which signed commitment it waits for. For Drizzle, Prisma or any SQL driver. | [jsr](https://jsr.io/@cosys/prismql) | [npm](https://www.npmjs.com/package/@cosys/prismql) |
| `@cosys/penlog`       | An append-only database of signed, encrypted records that syncs without a server that decides. Records can be redacted, answers say whether they can still change, and it runs on SQLite, Postgres, RocksDB or DuckDB. It comes with a tutorial. | [jsr](https://jsr.io/@cosys/penlog) | [npm](https://www.npmjs.com/package/@cosys/penlog) |
| `@cosys/inq`          | InQ, the stable database for app developers, built on PenLog: records are added and never changed, every answer says whether it can still change, and devices that write apart come to agree. It comes with a guide. | [jsr](https://jsr.io/@cosys/inq) | [npm](https://www.npmjs.com/package/@cosys/inq) |
| `@cosys/macer`        | The MACER records in TypeScript: types, CBOR codecs over `@cosys/cbor`, validity checks and JSON.                                                                                                                                              | [jsr](https://jsr.io/@cosys/macer)        | [npm](https://www.npmjs.com/package/@cosys/macer)        |
| `@cosys/func`         | A small functional standard library: `pipe`, `Maybe`, `Result`, `List`, `Task`, monoids and groups, and their laws as code that checks them, with a tutorial. No dependencies.                                                                 | [jsr](https://jsr.io/@cosys/func)         | [npm](https://www.npmjs.com/package/@cosys/func)         |
| `@cosys/graphoidal`   | Graphs, hypergraphs and the categories they generate, on `@cosys/func`: search, shortest paths, topological order, paths and walks, with a tutorial.                                                                                           | [jsr](https://jsr.io/@cosys/graphoidal)   | [npm](https://www.npmjs.com/package/@cosys/graphoidal)   |
| `@cosys/parquet`      | Reads local Parquet files, only the columns and rows you name, through a native addon, installed for you on the common platforms.                                                                                                              | [jsr](https://jsr.io/@cosys/parquet)      | [npm](https://www.npmjs.com/package/@cosys/parquet)      |
| `@cosys/arrow-flight` | Starts an Arrow Flight SQL server on this machine over a folder of Parquet files, behind a token, through a native addon, installed for you on the common platforms.                                                                           | [jsr](https://jsr.io/@cosys/arrow-flight) | [npm](https://www.npmjs.com/package/@cosys/arrow-flight) |
| `@cosys/datafusion`   | SQL and Substrait queries over tables you pass in, run by DataFusion through a native addon, installed for you on the common platforms. Queries only.                                                                                          | [jsr](https://jsr.io/@cosys/datafusion)   | [npm](https://www.npmjs.com/package/@cosys/datafusion)   |

<!-- cosys-packages:end -->

This package is licensed under the Apache License 2.0 (`LICENSE`).
