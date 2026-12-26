# @cosys/plugins

The marketplace's module host (ADR-21 §7, PLAN Milestone 22) and the core plugins built into the apps.

For a coding agent: [`skills/cosys-plugins/SKILL.md`](skills/cosys-plugins/SKILL.md) has short examples and the rules to keep.

A plugin is a WebAssembly module and a manifest. The host runs a module only when:

- its bytes match the size and SHA-256 the manifest pins;
- every import it declares is a `cosys` host function the manifest grants;
- it exports `memory`, `cosys_alloc` and `cosys_handle`.

Each event then gets a fresh instance. The app runs the host in its Expo DOM page, never in Hermes.

| File                   | What it holds                                                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/manifest.ts`      | The manifest's schema, the grants and the host functions each admits, the projections (share levels) and the view vocabularies                                   |
| `src/host.ts`          | `loadPlugin`: the checks, the import object and one call per event                                                                                               |
| `src/conversations.ts` | The `posts` projection, the `conversations` view and suggestion schemas, and `readConversations`, which drops output naming anything the projection did not hold |
| `src/core.ts`          | The core plugins, pinned in source                                                                                                                               |
| `src/generated/*.ts`   | Each core module as base64, written by `scripts/build-plugins.mjs`                                                                                               |
| `modules/<id>/`        | Each core plugin's Rust source                                                                                                                                   |

## Building a core plugin

```sh
rustup target add wasm32-unknown-unknown   # once
npm run plugins:build                      # rebuilds every module and its generated file
npm run plugins:check                      # in verify: fails when a module is not its source
cargo test --locked                        # in modules/<id>, the plugin's own logic
```

The build needs rustc 1.98.1. A newer compiler gives different bytes, so moving to one is its own commit, with the digests that change.

SOMA runs the same modules under wasmi in its kernel and pins the same manifests in `apps/soma/crates/soma-kernel/plugins.json`. A rebuilt module changes that file too, or the kernel does not build, and `apps/soma/src/lib/plugins.conformance.test.ts` fails until they agree.

## The cosys packages

| Package                                                        | What it is                                                                                                                                                                                    | Depends on                                      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| [`@cosys/crypto`](https://www.npmjs.com/package/@cosys/crypto) | Primitives over @noble: hashing, signing, ciphers, key agreement, PIN, base64, ULID.                                                                                                          | no workspace packages                           |
| [`@cosys/record`](https://www.npmjs.com/package/@cosys/record) | The record substrate: time, timestamps and references, tombstones, signed rows, the kinds, roles and claims registries, and views.                                                            | `zod`                                           |
| [`@cosys/log`](https://www.npmjs.com/package/@cosys/log)       | A typed logger: a closed code catalogue each app declares, primitive fields only, a buffered queue and an injected sink.                                                                      | `@cosys/crypto`, `@cosys/record`                |
| [`@cosys/qr`](https://www.npmjs.com/package/@cosys/qr)         | A QR encoder with no dependencies: byte mode, level M, versions 1 to 20. Returns the module matrix.                                                                                           | No workspace packages.                          |
| [`@cosys/peer`](https://www.npmjs.com/package/@cosys/peer)     | The networking half: identity, pairing, the wire, the mailbox, grants, revocation and erasure.                                                                                                | `@cosys/crypto`, `@cosys/record`                |
| [`@cosys/posts`](https://www.npmjs.com/package/@cosys/posts)   | The social modality: posts, reactions and reshares to a circle, with audience routing and landing rules.                                                                                      | `@cosys/crypto`, `@cosys/record`                |
| [`@cosys/bridge`](https://www.npmjs.com/package/@cosys/bridge) | The actor at the network's edge that turns a foreign protocol, such as a lab's FHIR or CSV export, into signed rows deposited into one patient's mailbox. Runs on a server, never on a phone. | `@cosys/crypto`, `@cosys/peer`, `@cosys/record` |
| [`@cosys/plugins`](https://www.npmjs.com/package/@cosys/plugins) | The plugin host: a WebAssembly module and its manifest, checked by size and SHA-256, run one event per call with only the host functions its manifest grants; the core plugins pinned in the build; signed listings and revocations. | `@cosys/crypto`, `zod` |
| [`piroh`](https://crates.io/crates/piroh) (Rust)               | The iroh endpoint `@cosys/peer` drives as its direct transport.                                                                                                                               | `iroh`                                          |
| [`prelay`](https://crates.io/crates/prelay) (Rust)             | The relay server: `iroh-relay` with an access check, so only the application's own builds can use it.                                                                                         | `iroh-relay`                                    |
| [`cosys-plugin-conversations`](https://crates.io/crates/cosys-plugin-conversations) (Rust) | The conversations plugin: threads, reposts, quotes and reactions over the posts projection, as WebAssembly. | `serde_json` |
| [`cosys-plugin-media`](https://crates.io/crates/cosys-plugin-media) (Rust) | The sound and video renderer: reads a container and describes it, as WebAssembly. | `serde_json` |
| [`cosys-plugin-pdf`](https://crates.io/crates/cosys-plugin-pdf) (Rust) | The PDF renderer: each page's text, as WebAssembly. | `serde_json`, `miniz_oxide` |
