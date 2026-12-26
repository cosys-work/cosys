# @cosys/arrow-flight

The loader door for vt's Flight SQL sidecar: a loopback Arrow Flight server over Parquet
snapshot tables, living in the `cosys-flight` and `cosys-flight-core` crates in this
repository and loaded from here.

`loadFlightAddon()` returns the addon at `VT_FLIGHT_ADDON` or `native/flight.node` beside
`src/`, or null where no addon is built. `flightServe(dir, port, tokenHex)` starts the server
(endpoint `127.0.0.1:port`, port 0 for OS-assigned) over the `.parquet` files in `dir`, each a
table named by its file stem, authenticated by the operator's token: tickets are HMAC-signed
and expiring, execution streams, and the handshake never returns the token. A statement is SQL
or a Substrait plan, and the executor is read-only: one that would define a table, write or change
the session is refused before it runs. The token comes from the caller's 0600 file and is never
logged.

Extracted from CoSys vt (`apps/vt/src/bridge/flight.ts` and the `vt flight serve` CLI command).
Apache-2.0.
