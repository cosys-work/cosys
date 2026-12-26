---
name: cosys-cbor
description: Encode and decode deterministic CBOR (RFC 8949) with @cosys/cbor. Use when writing bytes that will be signed or hashed, reading CBOR from another device, or when a decode error says an encoding is not deterministic.
---

# @cosys/cbor

CBOR.js with types. One value has one encoding, so two devices that agree on a value agree on its bytes
and on its hash.

```ts
import { CBOR } from '@cosys/cbor';
import { bytesToHex, hexToBytes } from '@cosys/crypto';

const item = CBOR.Map().set(CBOR.Int(1), CBOR.String('a')).set(CBOR.Int(2), CBOR.Boolean(true));
bytesToHex(item.encode()); // => 'a201616102f5'

const map = CBOR.decode(hexToBytes('a201616102f5'));
map.toDiagnostic(false); // => '{1:"a",2:true}'
```

Read a map by key, then check that nothing was left unread, so a field you do not know is refused:

```ts
if (!(map instanceof CBOR.Map)) throw new Error('expected a map');
map.get(CBOR.Int(1)).getString(); // => 'a'
map.checkForUnread(); // throws Exception
```

An encoding another library may accept is refused here:

```ts
CBOR.decode(hexToBytes('a2020101f5')); // throws Exception
```

## Rules

- Call the constructors without `new`: `CBOR.Map()`, `CBOR.Int(1)`.
- Integers of 64 bits come back from `getInt64`, `getUint64` and `getBigInt` as `bigint`.
- Sign and hash `encode()`'s bytes, never a JSON text of the same value.
- For a MACER record use the codecs of `@cosys/macer`, and do not write one by hand.
- `toDiagnostic(prettyPrint)` needs its argument.
- On a runtime without `Uint8Array.prototype.toHex`, such as Node 22, `toDiagnostic` throws a `TypeError`
  for a byte string. Encoding and decoding do not need it.

More: [README](../../README.md).
