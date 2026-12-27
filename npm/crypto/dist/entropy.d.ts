/**
 * The entropy source where the runtime has Web Crypto: Node (every test) and the clinic app's
 * webview (ADR-20 §14). React Native has none, and Metro picks `entropy.native.ts` instead by
 * its platform-extension rule, which reads the OS CSPRNG through `expo-crypto` (ADR-03). The
 * two files export the same three names, so nothing above this seam knows which it got.
 *
 * Split out of `src/lib/random.ts` when `src/lib/crypto` became `@cosys/crypto` (PLAN M12-B2):
 * the clinic app cannot import an Expo module, and TApp's bundle reads the same source it
 * always did.
 *
 * @module
 */
/** Cryptographically secure random bytes from the runtime's Web Crypto. */
export declare function randomBytes(byteCount: number): Uint8Array;
/**
 * Nothing to install: `@noble` reads `globalThis.crypto.getRandomValues`, which this runtime
 * already has. Kept so both variants export the same surface (`entropy.native.ts` installs
 * one on Hermes, which has none).
 */
export declare function installGlobalRandom(): void;
