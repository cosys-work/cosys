---
name: cosys-plugins
description: Load, run and write WebAssembly plugins with @cosys/plugins. Use when an app runs a plugin, when writing or rebuilding a core plugin in Rust, when a module is refused, or when checking a signed plugin listing.
---

# @cosys/plugins

A plugin is a WebAssembly module and a manifest that pins its hash and lists what it may reach. It
has no clock, network or storage, and each event gets a fresh instance.

## Run one

```ts
import { readConversations, type PostsProjection } from '@cosys/plugins/conversations';
import { CONVERSATIONS } from '@cosys/plugins/core';
import { loadPlugin } from '@cosys/plugins/host';

const plugin = await loadPlugin(CONVERSATIONS.module(), CONVERSATIONS.manifest);

// The plugin sees who, when and what answers what. It never sees the words of a post.
const posts: PostsProjection = {
  me: 'bina',
  posts: [
    { id: '01A', author: 'asha', at: 1000 },
    { id: '01B', author: 'bina', at: 2000, reply_to: '01A' },
  ],
  reshares: [],
  reactions: [],
};

const { view } = readConversations(plugin.call({ type: 'timeline' }, { posts }), posts);
view?.items.map((item) => item.id); // => ['01B', '01A']
```

Read a plugin's output through its vocabulary's reader (`readConversations` here). The reader drops
anything that names a post the plugin was not given.

## See why a module is refused

```ts
const changed = CONVERSATIONS.module();
changed[100] = (changed[100] ?? 0) ^ 1;
await loadPlugin(changed, CONVERSATIONS.manifest); // throws PluginRefused
```

`PluginRefused.reason` is one of:

- `manifest`: the manifest does not parse, or it reads something without the grant for it.
- `digest`: the bytes are not the size and SHA-256 the manifest pins.
- `invalid`: not WebAssembly.
- `import`: it imports something its grants do not give, or anything outside `cosys`.
- `export`: it lacks `memory`, `cosys_alloc` or `cosys_handle`.

## Write one

1. Copy the closest crate in `modules/`. The logic and its Rust tests live there.
2. List the least it needs in the manifest in `src/core.ts`: `grants` from `read`, `describe`,
   `suggest` and `render`, and `reads` for the projections.
3. Run `npm run plugins:build`. It needs rustc 1.98.1, since another version gives other bytes.
4. Put the new digest and size in `src/core.ts` and in SOMA's `crates/soma-kernel/plugins.json`.
5. Run `npm run plugins:check`, and `cargo test --locked` in the module's folder.

## Rules

- Import by subpath: `host`, `core`, `manifest`, `listing`, `conversations`. There is no root import.
- A plugin only suggests. The person confirms before a row is written.
- Never widen a grant to make a module load. Remove the import from the module.
- For a listed plugin, run it only when `listingProblem` in `listing` returns `null`.
- In a React Native app, run the host in a DOM page. Hermes has no WebAssembly.

More: [README](../../README.md).
