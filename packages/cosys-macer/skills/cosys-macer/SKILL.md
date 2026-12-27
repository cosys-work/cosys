---
name: cosys-macer
description: Encode, decode and check MACER records with @cosys/macer, the TypeScript codecs generated from the Lean specification. Use when turning a MACER record into bytes or JSON, checking one that arrived, or finding a concept's codec by name and version.
---

# @cosys/macer

Every MACER record type has a type and a codec named after it: `Metatype` and `MetatypeCodec`, `Cosign`
and `CosignCodec`. A codec goes to bytes and back, to JSON and back, and says whether a value is valid.

```ts
import { CONCEPTS, decode, encode, MetatypeCodec, type Metatype } from '@cosys/macer';
import { bytesToHex, hexToBytes } from '@cosys/crypto';

const temporal: Metatype = { $: 'temporal' };
const bytes = encode(MetatypeCodec, temporal);
bytesToHex(bytes); // => '8200a0'
decode(MetatypeCodec, bytes); // => { $: 'temporal' }
MetatypeCodec.toJson(temporal); // => { $: 'temporal' }
MetatypeCodec.valid(temporal); // => true
```

Bytes that are not the one encoding of a valid value are refused:

```ts
decode(MetatypeCodec, hexToBytes('820aa0')); // throws MacerError
```

`CONCEPTS` finds a codec by `name@version`, as a record names its concept:

```ts
Object.keys(CONCEPTS).includes('cosign@1'); // => true
```

## Rules

- A sum type is an object with its case under `$`. TypeScript narrows on it.
- Integers of 64 bits are `bigint`, and byte strings are `Uint8Array`.
- Hash and sign what `encode` gives. `toJson` is for people and logs.
- Do not edit `src/generated.ts`. It comes from the Lean declarations in `spec/`.
- This package says what a record's bytes are. For logs, merges, seals and access use `@cosys/meta`.

More: [README](../../README.md).
