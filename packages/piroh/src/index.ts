/**
 * Direct connections between two devices, for `createIrohTransport` in `@cosys/peer`.
 *
 * {@link loadPiroh} loads a native addon over the `piroh` crate: an iroh endpoint that reaches the one
 * relay it is given and the peers that relay introduces, and nothing else.
 *
 * ```ts
 * import { loadPiroh } from '@cosys/piroh';
 *
 * const binding = loadPiroh(); // null where there is no addon for this platform
 * ```
 *
 * @module
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** One stream, both ways. */
export interface PirohStream {
  /** Sends bytes to the peer. */
  send(bytes: ArrayBuffer): Promise<void>;
  /** Up to `max` bytes, or undefined once the peer has finished sending. */
  receive(max: number): Promise<ArrayBuffer | undefined>;
  /** Says this side has finished sending. */
  finish(): Promise<void>;
  /** Lets the stream go. */
  close(): Promise<void>;
}
/** One connection to a peer whose key has been checked. */
export interface PirohConnection {
  /** Opens a stream. The peer learns of it when something is sent. */
  openBi(): Promise<PirohStream>;
  /** Waits for a stream the peer opened. */
  acceptBi(): Promise<PirohStream>;
  /** `direct`, or `relay`, as it is now. */
  path(): string;
  /** The peer's endpoint id, in hex. */
  remoteEndpointId(): string;
  /** Refuses the peer, at once. */
  close(): void;
}
/** One bound endpoint. */
export interface PirohEndpoint {
  /** This endpoint's id, in hex: its public key. */
  endpointId(): string;
  /** Dials a peer by its endpoint id. */
  connect(endpointId: string): Promise<PirohConnection>;
  /** Waits for a peer to dial. Rejects once the endpoint is closed. */
  accept(): Promise<PirohConnection>;
  /** Closes the endpoint and everything on it. */
  close(): Promise<void>;
}
/** What `createIrohTransport` takes as its `binding`. */
export interface Piroh {
  /** Binds an endpoint with a 32-byte secret key, at one relay. */
  readonly PeerEndpoint: {
    bind(secretKey: ArrayBuffer, relayUrl: string): Promise<PirohEndpoint>;
  };
}

interface NativeStream {
  send(bytes: Uint8Array): Promise<void>;
  receive(max: number): Promise<Uint8Array | null>;
  finish(): Promise<void>;
  close(): Promise<void>;
}
interface NativeConnection extends Pick<PirohConnection, 'path' | 'remoteEndpointId' | 'close'> {
  openBi(): Promise<NativeStream>;
  acceptBi(): Promise<NativeStream>;
}
interface NativeEndpoint extends Pick<PirohEndpoint, 'endpointId' | 'close'> {
  connect(endpointId: string): Promise<NativeConnection>;
  accept(): Promise<NativeConnection>;
}
interface Native {
  bind(secretKey: Uint8Array, relayUrl: string): Promise<NativeEndpoint>;
}

const stream = (native: NativeStream): PirohStream => ({
  send: (bytes) => native.send(new Uint8Array(bytes)),
  receive: async (max) => {
    const read = await native.receive(max);
    return read === null ? undefined : read.slice().buffer;
  },
  finish: () => native.finish(),
  close: () => native.close(),
});
const connection = (native: NativeConnection): PirohConnection => ({
  openBi: async () => stream(await native.openBi()),
  acceptBi: async () => stream(await native.acceptBi()),
  path: () => native.path(),
  remoteEndpointId: () => native.remoteEndpointId(),
  close: () => native.close(),
});
const endpoint = (native: NativeEndpoint): PirohEndpoint => ({
  endpointId: () => native.endpointId(),
  connect: async (endpointId) => connection(await native.connect(endpointId)),
  accept: async () => connection(await native.accept()),
  close: () => native.close(),
});

/**
 * Where a build of your own is looked for: `native/piroh.node` beside `src/`, or under the working
 * directory for Deno from JSR, where a package has a web address and no folder.
 */
export const DEFAULT_ADDON: string = import.meta.url.startsWith('file:')
  ? join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'piroh.node')
  : resolve('native', 'piroh.node');

/** The addon npm installed for this platform, or null where there is none. */
function prebuilt(): string | null {
  const from = import.meta.url.startsWith('file:')
    ? import.meta.url
    : pathToFileURL(resolve('_')).href;
  try {
    return createRequire(from).resolve(`@cosys/piroh-${process.platform}-${process.arch}`);
  } catch {
    return null;
  }
}

/**
 * Loads the addon that `PIROH_ADDON` names, else a build at `DEFAULT_ADDON`, else the one npm installed
 * for this platform. Null when there is none.
 */
export function loadPiroh(
  env: Readonly<Record<string, string | undefined>> = process.env,
): Piroh | null {
  const path = env['PIROH_ADDON'] || (existsSync(DEFAULT_ADDON) ? DEFAULT_ADDON : prebuilt());
  if (path === null || !existsSync(path)) return null;
  const native = createRequire(resolve(path))(resolve(path)) as Native;
  return {
    PeerEndpoint: {
      bind: async (secretKey, relayUrl) =>
        endpoint(await native.bind(new Uint8Array(secretKey), relayUrl)),
    },
  };
}
