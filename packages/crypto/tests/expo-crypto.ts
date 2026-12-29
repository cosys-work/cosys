// Node stand-in for expo-crypto, wired up in vitest.config.mts. It reads Node's Web Crypto, the
// object `globalThis.crypto` is in Node and the one source `entropy.ts` and `@noble` read too, so a
// test that seeds the runtime's randomness seeds
// every draw. It holds the object itself rather than the global, so a test that takes the
// global away, as on Hermes, still has a source here to install.
import { webcrypto } from 'node:crypto';

function fill(bytes: Uint8Array): Uint8Array {
  // getRandomValues fills at most 65,536 bytes a call.
  for (let offset = 0; offset < bytes.length; offset += 65_536)
    webcrypto.getRandomValues(
      bytes.subarray(offset, Math.min(bytes.length, offset + 65_536)) as Uint8Array<ArrayBuffer>,
    );
  return bytes;
}

export function getRandomBytes(byteCount: number): Uint8Array {
  return fill(new Uint8Array(byteCount));
}

export function getRandomBytesAsync(byteCount: number): Promise<Uint8Array> {
  return Promise.resolve(getRandomBytes(byteCount));
}

export function getRandomValues<T extends ArrayBufferView>(typedArray: T): T {
  fill(new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength));
  return typedArray;
}
