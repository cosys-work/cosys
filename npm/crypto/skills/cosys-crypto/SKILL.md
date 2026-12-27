---
name: cosys-crypto
description: Hash, sign, encrypt, derive keys, check a PIN and make ids with @cosys/crypto. Use when code needs a hash, a signature, encryption, a passphrase key, random bytes, base64 or a ULID, or when a build cannot find Web Crypto.
---

# @cosys/crypto

Every cryptographic call goes through this package. It runs the same in React Native, browsers and
Node, and it holds no keys: where a key is stored is up to the caller.

## Encrypt under a passphrase

```ts
import { deriveKey, open, randomNonce, randomSalt, seal } from '@cosys/crypto';
import { fromUtf8, utf8 } from '@cosys/crypto/bytes';

const params = { m: 8192, t: 1, p: 1 }; // leave this out to get the default, which is stronger
const salt = randomSalt();
const nonce = randomNonce();
const key = await deriveKey('correct horse battery staple', salt, { params });

// The header is not secret, but a file whose header was edited will not open.
const header = utf8(JSON.stringify({ v: 1, ...params }));
const box = seal(key, nonce, utf8('hello'), header);

fromUtf8(open(key, nonce, box, header)); // => 'hello'
open(key, nonce, box, utf8('{"v":2}')); // throws DecryptionError
```

Store the salt, the nonce, the header and the box together. `tryOpen` returns `null` where `open`
throws. For a large file, use `sealStream` and `openStream`.

## Sign and verify

```ts
import { generateSigningKey, sign, signingPublicKey, verifySignature } from '@cosys/crypto';

const secret = generateSigningKey();
const message = utf8('I agree');
const signature = sign(message, secret);

verifySignature(signature, message, signingPublicKey(secret)); // => true
verifySignature(signature, utf8('I disagree'), signingPublicKey(secret)); // => false
```

## Check a PIN

```ts
import { createPinVerifier, parsePinVerifier, randomKey, verifyPin } from '@cosys/crypto';

const pinKey = randomKey(); // keep this in the platform's secure storage
const stored = JSON.stringify(createPinVerifier('4821', pinKey));

const verifier = parsePinVerifier(JSON.parse(stored));
if (!verifier) throw new Error('not a PIN record');
await verifyPin('4821', verifier, { pinKey }); // => true
await verifyPin('0000', verifier, { pinKey }); // => false
```

## Ids, hashes and text

```ts
import { sha256Hex } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import { isUlid, ulid, ulidTime } from '@cosys/crypto/ulid';

sha256Hex(utf8('abc')).slice(0, 8); // => 'ba7816bf'
fromUtf8(fromBase64(toBase64(utf8('नमस्ते')))); // => 'नमस्ते'

const first = ulid(1_700_000_000_000);
const second = ulid(1_700_000_000_000);
first < second; // => true
isUlid(first) && ulidTime(first) === 1_700_000_000_000; // => true
```

## Rules

- Never import `@noble/*` outside this package.
- Import `bytes`, `base64` and `ulid` by subpath. The root does not export them.
- Use a new `randomNonce()` for every `seal` under a key.
- Compare secrets with `constantTimeEqual`, never `===`.
- Check key-derivation parameters read from a file with `assertArgon2idParams` before using them.
- Never import `@cosys/crypto/entropy`. The bundler picks the right one. React Native needs
  `expo-crypto` installed.

More: [README](../../README.md).
