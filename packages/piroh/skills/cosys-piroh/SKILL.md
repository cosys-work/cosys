---
name: cosys-piroh
description: Connect two devices directly in Node, Bun or Deno with @cosys/piroh and @cosys/peer. Use when syncing across home routers without opening ports, when replacing a TCP or loopback transport with iroh, when a dial or an accept hangs, or when loadPiroh returns null.
---

# @cosys/piroh

Gives `createIrohTransport` in `@cosys/peer` its `binding`. npm installs a native addon for Linux (glibc),
macOS and Windows; there is nothing to compile there.

```ts
import { bytesToHex, randomKey } from '@cosys/crypto';
import { createIrohTransport, identityFromSeed, irohEndpointId } from '@cosys/peer';
import { loadPiroh } from '@cosys/piroh';

const binding = loadPiroh();
if (!binding) throw new Error('no addon for this platform');

const me = identityFromSeed('my-laptop', randomKey()); // keep the seed: it is this device
const friends = new Map<string, Uint8Array>(); // endpoint id to identity key, from pairing

const network = await createIrohTransport({
  binding,
  identity: me,
  relayUrl: 'https://relay.example',
  identify: async (endpointId) => friends.get(endpointId) ?? null, // null refuses a stranger
  resolve: async (identityKey) =>
    [...friends].find(([, key]) => bytesToHex(key) === bytesToHex(identityKey))?.[0] ?? null,
});
network.endpointId === irohEndpointId(me); // what your friends need to reach you
```

Then sync with `runSession`, as the `cosys-peer` skill shows, on `await network.connect(key)` and on each
stream of `network.accept()`.

## Rules

- `loadPiroh()` gives `null` when there is no addon for the platform. Check for it.
- **Start the dialling side's `runSession` before waiting for the other side.** A stream is seen only once
  something is sent on it, so waiting for `accept()` first hangs both.
- `identify` decides who may connect. Return the identity key of somebody paired, and `null` for anyone
  else. Never return a key because the caller claimed it.
- Pass the identity, never its secret key: the transport derives a key of its own from it.
- One relay, which you name. There is no default, and no public relay is contacted without your say.
- Deno from JSR has no addon of its own: add `npm:@cosys/piroh-linux-x64`, or the name for your platform,
  to a project with a `node_modules` folder.
- A connection may start through the relay and become direct. `path()` says which it is now.

More: [README](../../README.md).
