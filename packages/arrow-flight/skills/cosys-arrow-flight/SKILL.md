---
name: cosys-arrow-flight
description: Serve a folder of Parquet files as SQL tables over Arrow Flight SQL with @cosys/arrow-flight. Use when a BI tool, notebook or ADBC client on the same machine needs to query local snapshots, or when the server refuses its token, a ticket or a statement.
---

# @cosys/arrow-flight

Starts a Flight SQL server on `127.0.0.1`. The server is a Rust addon. npm installs a build of it on Linux (glibc, x64 and arm64), macOS (x64 and arm64) and Windows (x64), so there is nothing to do there.

Deno from JSR has no build of its own: add `npm:@cosys/arrow-flight-linux-x64`, or the name for your platform, to a project with a `node_modules` folder. Anywhere else, build it. From a checkout of [cosys-work/cosys](https://github.com/cosys-work/cosys), on Linux, with `protoc` installed:

```sh
cargo build --release --manifest-path crates/cosys-flight/Cargo.toml
cp crates/cosys-flight/target/release/libcosys_flight.so flight.node
export VT_FLIGHT_ADDON=$PWD/flight.node
```

On macOS the library ends in `.dylib`, and on Windows it is `cosys_flight.dll`.

Each `.parquet` file in the folder is a table named after the file, so `snapshots/cold.parquet` is `cold`. Port 0 asks for any free port, and the ready line says which one it was:

```ts
import { randomBytes } from 'node:crypto';
import { loadFlightAddon } from '@cosys/arrow-flight';

const addon = loadFlightAddon();
if (!addon) throw new Error('no addon for this platform');

const token = randomBytes(32).toString('hex');
const ready = await addon.flightServe('./snapshots', 0, token);
/^VT-FLIGHT-READY port=\d+$/.test(ready); // => true
```

Point a Flight SQL client at `grpc://127.0.0.1:<port>` and send the token as the header `authorization: Bearer <token>`. In Python, with `adbc-driver-flightsql`, that is the option `adbc.flight.sql.authorization_header`.

A token that is not hex, or is shorter than 16 bytes, is refused:

```ts
await addon.flightServe('./snapshots', 0, 'not a token'); // throws
await addon.flightServe('./snapshots', 0, 'abcd'); // throws
```

## Rules

- `loadFlightAddon()` gives `null` when there is no addon. Check for it.
- The promise resolves when the server is listening. The server then runs until the process ends; there is no call to stop it, so give it a process of its own.
- Keep the token in a file only its owner can read, and never print it. Anyone on this machine who has it can read every file in the folder.
- It listens on this machine only, without TLS. Do not forward the port to a network.
- Queries only. A statement that would define, write or set anything is refused.
- A query's ticket lasts five minutes. Ask for a new one after that.

More: [README](../../README.md).
