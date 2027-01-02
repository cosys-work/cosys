# prelay

`prelay` is the relay server for the cosys peer network. It is the `iroh-relay` 1.2.0 server with one addition: an access check, so that only the application's own builds can use the relay. A device presents a token derived for its own endpoint id, and the relay checks it against a few release keys it was configured with. It keeps no list of installs and asks no other service. Behind a flag, it can also issue its own short-lived pass to a device after checking a Google Play Integrity verdict itself, with no call to Google.

The phones that use it run [`piroh`](https://crates.io/crates/piroh), driven by [`@cosys/peer`](https://www.npmjs.com/package/@cosys/peer). Two phones meet at the relay and move to a direct path when they can see each other; while they cannot, the relay carries their encrypted traffic. It was built for a patient-held health record app, where it is one of the three hosts the app may reach.

## Status

Version 0.1.3. This is an early release and the configuration and the library API may change before 1.0.

The crate is a binary, `prelay`, with a library of the same name beside it.

## Install

```sh
cargo install prelay --locked
```

That installs the `prelay` binary. The relay protocol is the one thing both ends must agree on, so `iroh-relay` is pinned to exactly 1.2.0.

## Which devices it works with

These versions of `prelay` and [`piroh`](https://crates.io/crates/piroh) have been tested together:

| `piroh` | with iroh | `prelay` | with iroh-relay |
| ------- | --------- | -------- | --------------- |
| 0.1.2   | 1.2.0     | 0.1.2    | 1.2.0           |
| 0.1.2   | 1.7.0     | 0.1.2    | 1.2.0           |
| 0.1.2   | 1.2.0     | 0.1.3    | 1.2.0           |
| 0.1.2   | 1.7.0     | 0.1.3    | 1.2.0           |

In each pair, a device with its own token gets through the relay to another device, and one with a wrong token or none is refused. [CI](https://github.com/cosys-work/cosys/actions/workflows/relay-agreement.yml) runs that test when either crate changes, and every week against the newest iroh 1.x. Versions of iroh between these two have not been tested.

## Running it

```sh
prelay --config-path /etc/prelay/relay.toml
prelay --dev                       # plain HTTP on port 3340, for a relay on a LAN
prelay --mint <kid> <endpoint id>  # print the token a build with that key would present
```

`--mint` reads the same keys the relay would, prints one token and exits without opening a socket. Use it to check that a keys file and a build agree. Logs go to standard error; set `RUST_LOG` to change the level from `info`.

A minimal `relay.toml`:

```toml
http_bind_addr = "[::]:80"          # ACME's HTTP challenge; nothing a phone uses
enable_quic_addr_discovery = true   # UDP 7842: lets a phone learn its own public address
enable_metrics = false

[tls]
cert_mode = "LetsEncrypt"           # or "Manual" with manual_cert_path and manual_key_path, or "Reloading"
hostname = "relay.example.org"
contact = "ops@example.org"
https_bind_addr = "[::]:443"

[access]
keys_file = "/etc/prelay/relay-access.keys"

[limits.client.rx]
bytes_per_second = 65536            # a session is rows and the odd photograph, not video
max_burst_bytes = 262144
```

Open TCP 443 and UDP 7842. The configuration keys are the stock `iroh-relay` 1.2.0 ones, so an existing `relay.toml` works. What is new is the `[access]` table. Stock keys this relay does not support (metrics, the other access modes such as a shared token, `enable_relay = false`) are refused at start-up rather than ignored, so a config copied from somewhere else fails loudly instead of half-applying.

## The access check

Each connection carries a token in the `Authorization: Bearer` header, which `piroh` sends when the relay URL has a `relay_token` parameter:

```text
token = "v1." kid "." hex(HMAC-SHA256(key[kid], "tapp-relay-access/v1\n" endpoint_id "\n" kid))
```

`endpoint_id` is the lowercase hex id iroh prints, and the relay's own handshake has already proved the caller holds that endpoint's secret key before the check runs. A token is therefore useless on any other device. `@cosys/peer` derives the same token (`relayAccessToken`), and both sides test the same vector.

The keys file holds one line per release, `kid=<64 hex>`, with `#` starting a comment. `TAPP_RELAY_ACCESS_KEYS` in the environment, in the same format, wins over the file. To make a key for a new release:

```sh
echo "r2=$(openssl rand -hex 32)"
```

Add the line to the relay's keys file before the release ships, and build the same key into the release. Keep an old release's key until few installs remain on it. Removing a key costs those installs the direct path; in the cosys stack the mailbox still delivers.

This check keeps out strangers. It does not prove the caller is an unmodified copy of the app: the release key is inside every build made with it, and anyone who takes a build apart can mint tokens until that key is retired. Rotating the key each release is the remedy, and the Play Integrity pass below is the stronger check.

`[access] mode` is `"app-only"` (the default) or `"everyone"`, which admits any caller and logs a warning at start. Use `"everyone"` only for a development relay on a LAN. In `app-only` mode the relay will not start without keys.

## Several relays

Relays do not talk to each other, and a load balancer in front of them would send two devices to different relays, where they cannot meet. So each device holds its own list, which can change at any time, and chooses among them. A relay's part is to say when it is full:

```toml
[limits]
full_at = 5000    # connections held before a new one is refused
```

Past it, a new connection is refused with the reason `full`, and a device on `piroh` goes to its next relay. Nobody already connected is dropped. The relay needs to know nothing about the others.

## A relay inside an app

An app can be the relay for its person's paired devices while it runs:

```rust
use prelay::paired::PairedRelay;

async fn relay_for(devices: Vec<String>) -> Result<PairedRelay, String> {
    PairedRelay::start(([0, 0, 0, 0], 0).into(), devices).await
}
```

It admits those endpoint ids and nobody else, with no token, because the handshake proves the id. `set` changes the list, and a device taken off it is cut off at once. `stop`, or dropping it, ends the relay, and nothing is kept. It listens over plain HTTP: what passes between two devices is encrypted end to end, but the network can see which devices connect. Others reach it only where the computer can be reached: on the same network, at a public address or through a forwarded port.

## The relay pass (Play Integrity)

`[access] accept`, or `TAPP_RELAY_ACCEPT`, chooses which tokens the relay takes: `"derived-token"` (the default, the check above), `"play-integrity"` (relay passes only), or `"both"` (either, for a migration). Under `play-integrity` or `both` the relay serves two routes on a listener of its own (`[access] listen_addr`, `[::]:8443` by default), with the relay's certificate:

- `POST /access/challenge {"endpoint"}` answers `{"nonce"}`, a stateless nonce bound to the endpoint id and signed with the relay's pass key.
- `POST /access/pass {"endpoint","nonce","token"}` takes a Classic Play Integrity token over that nonce. The relay decrypts the JWE (A256KW, A256GCM) with the decryption key from the Play Console, verifies the inner ES256 signature with the Console's verification key, judges the verdict, and answers `{"pass","lifetimeSeconds"}`. The pass is a `p1.` token the device then presents on each connection.

The Play Console must be set to self-managed response encryption for this to work. Nothing is stored: the nonce and the pass are both MACs the relay recomputes, and the only memory is the rate limiter's request times, dropped after an hour. A refusal is logged as one word and the caller is told only that it was refused.

| Setting                                                                | Environment                             | Meaning                                                                                                                                                            |
| ---------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pass_keys_file`                                                       | `TAPP_RELAY_PASS_KEYS`                  | The relay's secret pass keys, `kid=<64 hex>` each. The first line signs; every line verifies. Rotate by putting a new key first and keeping the old one for a day. |
| `integrity_decryption_key_file`                                        | `TAPP_RELAY_INTEGRITY_DECRYPTION_KEY`   | The base64 decryption key from the Play Console. A secret: mode 600, never in a backup, never logged.                                                              |
| `integrity_verification_key_file`                                      | `TAPP_RELAY_INTEGRITY_VERIFICATION_KEY` | The base64 verification key from the Play Console.                                                                                                                 |
| `package_name`                                                         |                                         | The app's package as Google reports it.                                                                                                                            |
| `device_level`                                                         |                                         | `"basic"`, `"device"` (default) or `"strong"`.                                                                                                                     |
| `app`                                                                  |                                         | `"play-recognized"` (default) or `"any"`.                                                                                                                          |
| `licensing`                                                            |                                         | `"any"` (default) or `"licensed"`.                                                                                                                                 |
| `certificates`                                                         |                                         | Signing certificate digests as Google reports them. Empty means not checked.                                                                                       |
| `verdict_max_age_secs`, `verdict_clock_skew_secs`                      |                                         | 300 and 60.                                                                                                                                                        |
| `nonce_validity_secs`                                                  |                                         | 600.                                                                                                                                                               |
| `pass_lifetime_secs`, `pass_max_lifetime_secs`, `pass_clock_skew_secs` |                                         | 86400 (a day), 604800, and 60.                                                                                                                                     |
| `challenges_per_endpoint_per_hour`                                     |                                         | 6 from one client. Past it the routes answer 429.                                                                                                                  |
| `challenges_per_client_per_hour`                                       |                                         | 120 across both routes, per IPv4 address or IPv6 /64, generous for carrier NAT.                                                                                    |
| `challenges_max_tracked`                                               |                                         | 100000 clients. Past it the ones heard from longest ago are forgotten.                                                                                             |

Each kind of token the relay accepts needs its keys, and passes also need the Play Integrity keys and the listener; anything missing or malformed stops the start. A timing of 0, or more than an hour (ten minutes for the clock skews), also stops it. The routes need `cert_mode` set to `"Manual"` or `"Reloading"`, because under `"LetsEncrypt"` the certificate stays inside `iroh-relay`. Under `--dev` they serve plain HTTP.

## What stays open to anyone

The QUIC address-discovery port (UDP 7842), which tells a caller its own public address and relays nothing, and the relay's probe paths.

## The library

The binary is a thin layer over these modules, which you can use to embed the relay or its checks in your own server:

| Module      | What it holds                                                                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access`    | `ReleaseKeys` (parse, `check`, `mint`), `PassKeys` (passes and nonces), `AppOnly`, the `iroh-relay` access control that routes a token by its prefix, and `Refusal`. |
| `config`    | `Config`, the TOML file, plus the functions that turn it into an `iroh-relay` server config, the access control and the access routes' TLS.                          |
| `http`      | `AccessService`, the two access routes, with their rate limiter and connection limits, and `serve`.                                                                  |
| `integrity` | `IntegrityKeys` (open and verify a Play Integrity token), `VerdictRules` and `judge`.                                                                                |
| `room` | `Room`: refusing new devices when the relay is full. |
| `paired` | `PairedRelay`: a relay inside an app, for its paired devices. |

## Tests

```sh
cargo test --locked
```

The unit tests cover the token derivation against the vector `@cosys/peer` also tests, passes and nonces, the AES key unwrap against the RFC 3394 vector, the verdict rules, the access routes and their rate limits, and the config's refusals. The integration test starts an `iroh-relay` server with the access check in process and shows that only an endpoint presenting its own token, or under Play Integrity its own live pass, is admitted.

## The other packages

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

## The other crates

<!-- cosys-crates:start (edit the root README, then node scripts/check-readmes.mjs --write) -->

| Crate | What it is | crates.io |
| --- | --- | --- |
| `piroh` | An iroh endpoint that reaches one relay and the peers it introduces: the direct transport of the peer network. | [crates.io](https://crates.io/crates/piroh) |
| `prelay` | iroh-relay with an access check, so only an application's own builds can use the relay. | [crates.io](https://crates.io/crates/prelay) |
| `cosys-parquet` | The Parquet reader behind `@cosys/parquet`. | [crates.io](https://crates.io/crates/cosys-parquet) |
| `cosys-datafusion` | The Node addon behind `@cosys/datafusion`. | [crates.io](https://crates.io/crates/cosys-datafusion) |
| `cosys-datafusion-core` | What that addon runs: SQL and Substrait plans over tables you pass in. | [crates.io](https://crates.io/crates/cosys-datafusion-core) |
| `cosys-flight` | The Node addon behind `@cosys/arrow-flight`. | [crates.io](https://crates.io/crates/cosys-flight) |
| `cosys-flight-core` | What that addon runs: the Flight SQL server over local Parquet files. | [crates.io](https://crates.io/crates/cosys-flight-core) |
| `cosys-plugin-media` | A WebAssembly plugin that reads the container of a sound or video file, and reports its length, size and codec. | [crates.io](https://crates.io/crates/cosys-plugin-media) |
| `cosys-plugin-pdf` | A WebAssembly plugin that reads the text of each page of a PDF. | [crates.io](https://crates.io/crates/cosys-plugin-pdf) |
| `cosys-penlog` | PenLog in Rust: the same records, tiles and rules as `@cosys/penlog`, on SQLite, RocksDB or Postgres. | [crates.io](https://crates.io/crates/cosys-penlog) |

<!-- cosys-crates:end -->

## Licence

Apache-2.0. See [LICENSE](./LICENSE).

## More

For further information, support and collaboration, see [cosys.work](https://cosys.work).
