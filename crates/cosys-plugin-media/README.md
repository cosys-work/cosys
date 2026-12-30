# cosys-plugin-media

A core plugin of the cosys apps, built to WebAssembly (`wasm32-unknown-unknown`).

A renderer for sound and video in posts. It reads an MP3, MP4, Ogg or WebM container by hand, refuses one that is malformed, and describes it (length, codec, size, channels and rate, whether a video has sound) for the app to play with its own player. It decodes nothing.

## How it runs

A host instantiates the module once per event with a strict import object: one import module,
`cosys`, and only the functions its manifest grants. There is no WASI, no clock, no network and no
randomness. The ABI is version 1 of `@cosys/plugins` (JSON over linear memory, one event per call):
the module exports `memory`, `cosys_alloc` and `cosys_handle`.

Two hosts run it: the health apps' web-page host in [`@cosys/plugins`](https://www.npmjs.com/package/@cosys/plugins),
and SOMA's wasmi host, interpreted, with fuel and memory limits. Both give it the same events and
read the same output.

## Building

The build is reproducible: rustc 1.101.0, `--locked`, the crate's release profile, and every local
path remapped (`scripts/build-plugins.mjs` in the repository). The bytes an app ships are pinned by
SHA-256 in `@cosys/plugins`' `core.ts`.

## Licence

Apache-2.0.
