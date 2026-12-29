import { bytesToHex, ed25519 } from './deps.ts';
import { deriveTransportSeed, type DeviceIdentity } from './identity.ts';
import { relayAccessToken, withRelayAccess, type RelayAccessKey } from './relay-access.ts';
import type { Listening } from './relay-order.ts';
import {
  PeerStreamError,
  type ConnectionPath,
  type PeerStream,
  type PeerTransport,
} from './transport.ts';

/** How many addresses a stream reports for the known-address book (PLAN M58-7 (c)). */
const KNOWN_MAX = 4;

/**
 * `PeerTransport` over iroh (ADR-15 §1, §9 step 3).
 *
 * The binding is **injected**, and that is the design rather than a testing convenience. The
 * native module is a React Native turbo module (`packages/peer-iroh`), and this package is pure
 * TypeScript that runs in Node: it imports no React Native module and cannot, or its suite
 * stops running on a laptop. So `IrohBinding` below is the shape of what
 * `uniffi-bindgen-react-native` generates, written out by hand; `src/lib/peer.ts` hands the
 * real module in, and the tests hand in a fake. The seam also means `session.ts` runs over
 * this transport without knowing it exists, which was the claim `transport.ts` was written to
 * make.
 *
 * ## Whose key the endpoint has
 *
 * **Not the identity's.** ADR-14 §2 allowed either, and the RUNBOOK left it open. The endpoint
 * binds with `deriveTransportSeed(identity, 'iroh/v1')`, so the key that signs grants,
 * revocations and directory records never enters a 7 MB networking stack. What binds the
 * endpoint to the person is the directory record, which the identity signs and which carries
 * the endpoint id: a peer dials the id its paired partner published, and nothing else.
 *
 * That makes two lookups the caller has to supply, and both are about pairing rather than the
 * network:
 *
 * - `resolve(identityKey)`: the endpoint id a peer published in its signed record, or null.
 * - `identify(endpointId)`: who an incoming connection is, or null to refuse it. **Null is the
 *   default answer for anybody not paired**, so the transport never hands a stream from a
 *   stranger to the session. The session would refuse one anyway (the handshake is signed),
 *   but a stranger should not get as far as spending the phone's CPU on a handshake.
 *
 * `PeerStream.remoteKey` is then the peer's **identity** key, which is what `runSession` checks
 * the handshake against.
 */

/** One QUIC bi-stream: `PeerBiStreamLike` in the generated bindings. */
export interface IrohBiStream {
  /** Writes `bytes` to the stream. */
  send(bytes: ArrayBuffer): Promise<void>;
  /** Up to `max` bytes, or `undefined` once the peer has finished sending. */
  receive(max: number): Promise<ArrayBuffer | undefined>;
  /** Says this side has finished sending; the peer's `receive` then answers `undefined`. */
  finish(): Promise<void>;
  /** Closes the stream. */
  close(): Promise<void>;
}

/** One connection: `PeerConnectionLike`. */
export interface IrohConnection {
  /** Opens a bi-stream to the peer, from the side that dialled. */
  openBi(): Promise<IrohBiStream>;
  /** Waits for the peer to open a bi-stream, on the side that accepted. */
  acceptBi(): Promise<IrohBiStream>;
  /** `direct` or `relay`. */
  path(): string;
  /** The endpoint id TLS authenticated, lowercase hex. */
  remoteEndpointId(): string;
  /** The `ip:port` addresses iroh holds a path on, selected first; absent on an older binding. */
  remoteAddresses?(): string[];
  /** Closes now, for a refusal. A session's connection is let go by dropping it instead. */
  close(): void;
}

/** One bound endpoint: `PeerEndpointLike`. */
export interface IrohEndpoint {
  /** This endpoint's id, lowercase hex. */
  endpointId(): string;
  /** Dials the endpoint id `nodeId`. The signal, when given, aborts the dial. */
  connect(nodeId: string, asyncOpts_?: { signal: AbortSignal }): Promise<IrohConnection>;
  /** Waits for the next incoming connection. Rejects once the endpoint is closed. */
  accept(): Promise<IrohConnection>;
  /** Closes the endpoint, which ends any pending `accept`. */
  close(): Promise<void>;
  /**
   * Where a phone on the same network can reach this endpoint, `ip:port` (ADR-35 §1; PLAN M51-9).
   * Only a desk's binding answers it; a phone's never listens on its network and has none.
   */
  boundAddresses?(): Promise<readonly string[]> | readonly string[];
  /**
   * Dials an invite's endpoint for a pairing session, on its own protocol (`tapp/pair/1`; ADR-18
   * §4.6, PLAN M59-2). A phone's binding has it; a desk's pairs by the clinic route.
   */
  connectPairing?(nodeId: string): Promise<IrohConnection>;
  /** Admits pairing sessions while `open`: the invite screen opens it as it shows the invite. */
  setPairingOpen?(open: boolean): void;
  /** Waits for the next pairing session dialled to the open invite. */
  acceptPairing?(): Promise<IrohConnection>;
  /** This phone's addresses on its own network, for a QR shown in the room (call R4). */
  localAddresses?(): readonly string[];
}

/** The module `@tapp/peer-iroh` exports, or as much of it as this file uses. */
export interface IrohBinding {
  /** The endpoint class, which binds with a secret key and a relay URL. */
  readonly PeerEndpoint: {
    bind(secretKey: ArrayBuffer, relayUrl: string): Promise<IrohEndpoint>;
  };
}

/**
 * What `createIrohTransport` needs: the binding, the identity, the relay, and the two pairing
 * lookups.
 */
export interface IrohTransportOptions {
  /** The native module, or a fake in tests. */
  readonly binding: IrohBinding;
  /**
   * This device's identity. The endpoint binds with a seed derived from it (`irohTransportSeed`),
   * not with its key.
   */
  readonly identity: DeviceIdentity;
  /** The one relay ADR-12 §4 names. Handed in, never written down here (`check-no-egress`). */
  readonly relayUrl: string;
  /**
   * **Where this endpoint listens and which relays it dials through** (`listening` in
   * `relay-order.ts`; ADR-38 §5, PLAN M58-6), from operator entries the app verified against its
   * pinned directory keys: its one home, and the relays it only dials through, which iroh never homes
   * on. Absent, it homes on `relayUrl` and dials nowhere else.
   *
   * **Ours gets the build's token, an operator's relay only a `p2.` pass** (call O3): a signed pass
   * a listed relay checks with public keys, bound to the endpoint the handshake authenticated, so
   * it is worth nothing to the operator anywhere else. A `v1.` or `p1.` token is our relay's
   * secret's work and never leaves for another host.
   */
  readonly listening?: Listening;
  /**
   * The build's relay release key, or null for a build with none (ADR-15 §9 step 3, amended
   * 2026-09-27). With one, the endpoint presents the token `relay-access.ts` derives for its own
   * id; without one it presents nothing, which only a relay admitting everyone accepts.
   */
  readonly relayAccess?: RelayAccessKey | null;
  /**
   * The token to present, chosen per the build's relay-access flag (`relay-pass.ts`,
   * `createRelayTokenSource`). When given it wins over `relayAccess`; null presents nothing.
   */
  readonly relayToken?: (endpointId: string) => Promise<string | null>;
  /**
   * Identity key → the endpoint id that peer published in its signed directory record, or a dial
   * target with the addresses it is known to be at (`dialTarget`; a desk's QR, ADR-35 §1).
   */
  resolve(identityKey: Uint8Array): Promise<string | null>;
  /** Endpoint id → the identity of a paired peer, or null to refuse the connection. */
  identify(endpointId: string): Promise<Uint8Array | null>;
  /** How long a dial may take before the caller falls back to the mailbox. Default 10 s. */
  readonly dialTimeoutMs?: number;
  /** How long an accepted connection may take to open its stream. Default 10 s. */
  readonly streamTimeoutMs?: number;
  /** Bytes per native read. Default 64 KiB, the size of one sealed chunk (`wire.ts`). */
  readonly readBytes?: number;
  /**
   * Binds as this computer's own desk endpoint (`irohDeskSeed`) rather than the identity's one
   * (ADR-35 §4; PLAN M51-9): every computer of a clinic holds the same key, and each desk in the
   * room is reached at its own.
   */
  readonly desk?: boolean;
  /**
   * An endpoint already bound, used as it is instead of binding one (PLAN M51-6): a desk's, which
   * `piroh::desk` binds for desks and phones together. Its key is the caller's to have chosen.
   */
  readonly endpoint?: IrohEndpoint;
}

/** A `PeerTransport` over one bound iroh endpoint. */
export interface IrohTransport extends PeerTransport {
  /** This endpoint's id, lowercase hex: what goes in the directory record. */
  readonly endpointId: string;
  /** Where a phone on the same network can reach it, or none where the binding cannot say. */
  addresses(): Promise<readonly string[]>;
  /**
   * The invite with a session's carrier on this same endpoint (ADR-18 §4.6; PLAN M59-2), so pairing
   * binds nothing of its own: one identity, one endpoint. Null on a binding with no pairing
   * protocol (a desk's); absent on a test's transport.
   */
  readonly pairing?: PairingCarrier | null;
  /**
   * Where it was bound to listen, as `relayLine` settled it: the `listening` it was handed, or ours
   * alone when it held no `p2.` pass for an operator's relay (`downgraded`). Its record names these
   * `operators`, so it never names a relay it is not at. Absent on a test's transport.
   */
  readonly listening?: Listening & { readonly downgraded: boolean };
}

/** The label `deriveTransportSeed` separates the iroh key under (ADR-14 §2). */
export const IROH_TRANSPORT_LABEL = 'iroh/v1';

/** The seed the endpoint binds with. Exported so the tests can assert what crossed the FFI. */
export function irohTransportSeed(identity: DeviceIdentity): Uint8Array {
  return deriveTransportSeed(identity, IROH_TRANSPORT_LABEL);
}

/**
 * The endpoint id this identity binds as, without binding anything.
 *
 * An iroh endpoint id is an Ed25519 public key in lowercase hex, so it is computable here. The
 * directory record can carry it before the native module has loaded, and a test can check the
 * two agree.
 */
export function irohEndpointId(identity: DeviceIdentity): string {
  return bytesToHex(ed25519.getPublicKey(irohTransportSeed(identity)));
}

/**
 * A desk's own endpoint seed (ADR-35 §4, PLAN M51-4). Every computer of a clinic holds the same
 * clinic key, so `irohTransportSeed` gives them all one endpoint id; desks that talk to each other
 * need one each. The device id goes into the label, so each desk's key is its own and still
 * derived from the clinic key, and the roster row the clinic key signs is what binds it.
 */
export function irohDeskSeed(identity: DeviceIdentity): Uint8Array {
  return deriveTransportSeed(identity, `${IROH_TRANSPORT_LABEL}/desk/${identity.deviceId}`);
}

/** The endpoint id a desk binds as (`irohDeskSeed`), without binding anything. */
export function irohDeskEndpointId(identity: DeviceIdentity): string {
  return bytesToHex(ed25519.getPublicKey(irohDeskSeed(identity)));
}

/** A copy that owns its whole buffer, because the FFI takes an `ArrayBuffer`, not a view. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

function asPath(path: string): ConnectionPath {
  return path === 'direct' || path === 'relay' ? path : 'unknown';
}

/**
 * A native failure, renamed for the session.
 *
 * `runSession` records an interrupted session's `reason` as the error's **name**, and the
 * generated errors carry the Rust message, which can include an address. ADR-03 rule 8 keeps key
 * material out of logs, and there is no reason for an address to be in one either.
 */
function streamError(what: string): PeerStreamError {
  return new PeerStreamError(what);
}

async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  what: string,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(streamError(`${what} took longer than ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

function refuse(connection: IrohConnection): void {
  try {
    connection.close();
  } catch {
    // Already closed by the other side.
  }
}

function wrapStream(
  remoteKey: Uint8Array,
  connection: IrohConnection,
  stream: IrohBiStream,
  readBytes: number,
): PeerStream {
  return {
    remoteKey,
    path: () => {
      try {
        return asPath(connection.path());
      } catch {
        return 'unknown';
      }
    },
    reach: () => {
      try {
        const addresses = connection.remoteAddresses?.() ?? [];
        return addresses.length === 0
          ? null
          : { endpointId: connection.remoteEndpointId(), addresses: addresses.slice(0, KNOWN_MAX) };
      } catch {
        return null;
      }
    },
    async send(bytes) {
      try {
        await stream.send(toArrayBuffer(bytes));
      } catch {
        throw streamError('the connection dropped while sending');
      }
    },
    async finish() {
      try {
        await stream.finish();
      } catch {
        throw streamError('the connection dropped while finishing');
      }
    },
    async *receive() {
      for (;;) {
        let chunk: ArrayBuffer | undefined;
        try {
          chunk = await stream.receive(readBytes);
        } catch {
          throw streamError('the connection dropped while receiving');
        }
        if (chunk === undefined) return;
        if (chunk.byteLength > 0) yield new Uint8Array(chunk);
      }
    },
    async close() {
      try {
        await stream.close();
      } catch {
        // Closing what is already gone is how an interrupted session normally ends.
      }
    },
  };
}

/**
 * Binds this device's endpoint and returns it as a `PeerTransport`.
 *
 * Throws if the endpoint cannot bind (no network, a relay URL the crate refuses). The caller
 * treats that exactly like an unreachable peer: the mailbox is the floor (ADR-15 §Context).
 */
/**
 * A dial target with the addresses a peer is known to be at (ADR-35 §1, §6; PLAN M51-2): the shape
 * the native `connect` reads, `<id>/<ip:port>,<ip:port>`, which a desk's QR carries. With no
 * addresses it is the endpoint id alone, dialled through the relay.
 */
export function dialTarget(
  endpointId: string,
  addresses: readonly string[] = [],
  relays: readonly string[] = [],
): string {
  const at = addresses.length === 0 ? endpointId : `${endpointId}/${addresses.join(',')}`;
  // Where she listens (PLAN M58-6), after a space: the native side dials only relays it was bound
  // with, and with none named, its home.
  return [at, ...relays.filter((url) => url !== '' && !/\s/.test(url))].join(' ');
}

/** The endpoint id a dial target names, without its addresses. */
export function targetEndpointId(target: string): string {
  const first = target.trim().split(/\s+/u)[0] ?? '';
  const slash = first.indexOf('/');
  return slash === -1 ? first : first.slice(0, slash);
}

/**
 * The one string `bind` takes for an endpoint's relays (PLAN M58-6): its home, then a lone `|` and
 * the relays it only dials through, each with the token it may present, separated by spaces, which
 * no URL holds. Ours, as `endpoint.ts` names it, carries the build's token; any other relay carries
 * a `p2.` pass and nothing else.
 *
 * **An operator's relay is home only with a `p2.` pass to show it** (review of #698). A listed relay
 * admits a phone by that pass alone (call O3), so a build presenting a derived token (`v1.`) or a
 * `p1.` pass, or none, would bind there and be refused, and nobody could reach it. Then it listens
 * at ours instead, names no operator, and dials through ours alone, and says so (`downgraded`).
 */
export function relayLine(
  ours: string,
  listening: Listening | undefined,
  token: string | null,
): { readonly line: string; readonly listening: Listening & { readonly downgraded: boolean } } {
  const signed = token?.startsWith('p2.') === true;
  // A clinic's desk token goes to ours and to a site's relay, named with its pin, which admits its
  // own clinic's desks (ADR-38 §4; PLAN M58-4 (c)); never to an operator's.
  const desk = token?.startsWith('d1.') === true;
  const site = (url: string) => desk && url.includes('#pin=');
  // Each relay of ours takes the build's token (ADR-15 §9 as amended 2026-12-28).
  const pool = listening?.pool ?? { homes: [ours], all: [ours] };
  const isOurs = (url: string) => pool.all.includes(url);
  // A paired person's device knows its people by their ids, and is shown no token (PLAN M58-16).
  const offered = listening?.offered ?? [];
  const tokenFor = (url: string) =>
    !offered.includes(url) && (isOurs(url) || signed || site(url)) ? token : null;
  const usable = (url: string): boolean => url !== '' && !/\s/.test(url);
  const asked = listening ?? { home: ours, operators: [], dialOnly: [] };
  const downgraded = !isOurs(asked.home) && !signed && !site(asked.home);
  const settled: Listening = downgraded
    ? {
        home: pool.homes[0] ?? ours,
        operators: [],
        dialOnly: pool.all.filter((url) => !pool.homes.includes(url)),
        alsoHome: [...pool.homes.slice(1), ...offered],
        ...(offered.length === 0 ? {} : { offered }),
      }
    : asked;
  // With no pass an operator's relay admits, a relay to dial through would refuse it too.
  const dialOnly = settled.dialOnly.filter((url) => usable(url) && (isOurs(url) || signed));
  const alsoHome = (settled.alsoHome ?? []).filter(
    (url) => usable(url) && url !== settled.home &&
      (isOurs(url) || offered.includes(url) || signed || site(url)),
  );
  const line = [
    withRelayAccess(settled.home, tokenFor(settled.home)),
    ...alsoHome.map((url) => withRelayAccess(url, tokenFor(url))),
    ...(dialOnly.length === 0 ? [] : ['|', ...dialOnly.map((url) => withRelayAccess(url, tokenFor(url)))]),
  ].join(' ');
  return {
    line,
    listening: { ...withoutAlsoHome(settled), dialOnly, ...(alsoHome.length === 0 ? {} : { alsoHome }), downgraded },
  };
}

function withoutAlsoHome({ alsoHome: _, ...rest }: Listening): Listening {
  return rest;
}

export async function createIrohTransport(options: IrohTransportOptions): Promise<IrohTransport> {
  const dialTimeoutMs = options.dialTimeoutMs ?? 10_000;
  const streamTimeoutMs = options.streamTimeoutMs ?? 10_000;
  const readBytes = options.readBytes ?? 64 * 1024;

  // The token is for this endpoint's own id, which is computable before binding.
  const ownId = options.desk === true ? irohDeskEndpointId(options.identity) : irohEndpointId(options.identity);
  // An empty relay URL is no relay (ADR-35 §6): the endpoint reaches only the addresses a dial
  // names, and there is no relay to present a token to.
  const token =
    options.relayUrl === ''
      ? null
      : options.relayToken !== undefined
        ? await options.relayToken(ownId)
        : options.relayAccess == null
          ? null
          : relayAccessToken(options.relayAccess, ownId);
  const settled = options.relayUrl === '' ? null : relayLine(options.relayUrl, options.listening, token);
  const relayUrl = settled?.line ?? '';
  const endpoint =
    options.endpoint ??
    (await options.binding.PeerEndpoint.bind(
      toArrayBuffer(options.desk === true ? irohDeskSeed(options.identity) : irohTransportSeed(options.identity)),
      relayUrl,
    ));
  const endpointId = endpoint.endpointId();
  let closed = false;

  return {
    localKey: options.identity.publicKey,
    endpointId,
    pairing: createIrohPairingCarrier(endpoint, { dialTimeoutMs, readBytes: 1024 }),
    ...(settled === null ? {} : { listening: settled.listening }),

    async addresses() {
      return endpoint.boundAddresses === undefined ? [] : [...(await endpoint.boundAddresses())];
    },

    async connect(remoteKey) {
      const target = await options.resolve(remoteKey);
      if (target === null) throw streamError('the peer has published no direct address');

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let connection: IrohConnection;
      try {
        connection = await withTimeout(
          endpoint.connect(target, controller ? { signal: controller.signal } : undefined),
          dialTimeoutMs,
          'the dial',
          () => controller?.abort(),
        );
      } catch (error) {
        if (error instanceof PeerStreamError) throw error;
        throw streamError('the peer could not be reached');
      }

      // TLS authenticated *an* endpoint. This is the check that it is the one the peer's own
      // signed record named, and not merely something that answered at that address.
      if (connection.remoteEndpointId() !== targetEndpointId(target)) {
        refuse(connection);
        throw streamError('the endpoint that answered is not the one the peer published');
      }
      let stream: IrohBiStream;
      try {
        stream = await connection.openBi();
      } catch {
        throw streamError('the connection would not open a stream');
      }
      return wrapStream(remoteKey, connection, stream, readBytes);
    },

    async *accept() {
      while (!closed) {
        let connection: IrohConnection;
        try {
          connection = await endpoint.accept();
        } catch {
          // The endpoint was closed, which is how listening stops.
          return;
        }

        let identityKey: Uint8Array | null;
        try {
          identityKey = await options.identify(connection.remoteEndpointId());
        } catch {
          identityKey = null;
        }
        // Not somebody this account paired with. Closed rather than dropped: a dropped object is
        // freed when the garbage collector gets to it, and until then the dialler would sit
        // waiting for a handshake that is never coming.
        if (identityKey === null) {
          refuse(connection);
          continue;
        }

        let stream: IrohBiStream;
        try {
          stream = await withTimeout(connection.acceptBi(), streamTimeoutMs, 'the stream');
        } catch {
          refuse(connection);
          continue;
        }
        yield wrapStream(identityKey, connection, stream, readBytes);
      }
    },

    async close() {
      if (closed) return;
      closed = true;
      try {
        await endpoint.close();
      } catch {
        // Already closed.
      }
    },
  };
}

/**
 * The carrier an invite with a session travels by (ADR-18 §4.6; PLAN M59-2): the phone's own
 * endpoint, on the pairing protocol, which the native side admits only while an invite is open.
 *
 * **It reaches nothing new.** A dial goes to the endpoint id the invite named, at the addresses a QR
 * carried and through this build's own relay (the endpoint was bound with it), as every dial does.
 * The relays an invite names are never dialled: a host from an invite is not one the build allows
 * (AGENTS.md rule 2). `PeerStream.remoteKey` is the endpoint id iroh authenticated, which
 * `dialPairing` checks against the invite before it sends the secret.
 */
export interface PairingCarrier {
  /** The endpoint id an invite names, lowercase hex. */
  readonly endpointId: string;
  /** The addresses a QR may carry; none for a paste (call R4). */
  addresses(): readonly string[];
  /** Admits pairing sessions while the invite shows, and refuses them once it does not. */
  open(open: boolean): void;
  /** Dials an invite's endpoint. Rejects when no path exists in time: the fallback is next. */
  dial(session: { readonly endpoint: string; readonly addresses: readonly string[] }): Promise<PeerStream>;
  /** The pairing sessions dialled to the open invite, one stream each. */
  accept(): AsyncIterable<PeerStream>;
}

/** A pairing carrier over a bound endpoint, or null for one that has no pairing protocol (a desk's). */
export function createIrohPairingCarrier(
  endpoint: IrohEndpoint,
  options: { readonly dialTimeoutMs?: number; readonly readBytes?: number } = {},
): PairingCarrier | null {
  const { connectPairing, acceptPairing, setPairingOpen } = endpoint;
  if (connectPairing === undefined || acceptPairing === undefined || setPairingOpen === undefined) return null;
  const dialTimeoutMs = options.dialTimeoutMs ?? 10_000;
  const readBytes = options.readBytes ?? 1024;
  const hex = (id: string) => Uint8Array.from(id.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  return {
    endpointId: endpoint.endpointId(),
    addresses: () => [...(endpoint.localAddresses?.() ?? [])],
    open: (open) => setPairingOpen.call(endpoint, open),
    async dial(session) {
      let connection: IrohConnection;
      try {
        connection = await withTimeout(
          connectPairing.call(endpoint, dialTarget(session.endpoint, session.addresses)),
          dialTimeoutMs,
          'the pairing dial',
        );
      } catch {
        throw streamError('the inviter could not be reached');
      }
      let stream: IrohBiStream;
      try {
        stream = await connection.openBi();
      } catch {
        refuse(connection);
        throw streamError('the pairing session would not open a stream');
      }
      return wrapStream(hex(connection.remoteEndpointId()), connection, stream, readBytes);
    },
    async *accept() {
      for (;;) {
        let connection: IrohConnection;
        try {
          connection = await acceptPairing.call(endpoint);
        } catch {
          return;
        }
        let stream: IrohBiStream;
        try {
          stream = await withTimeout(connection.acceptBi(), 10_000, 'the pairing stream');
        } catch {
          refuse(connection);
          continue;
        }
        yield wrapStream(hex(connection.remoteEndpointId()), connection, stream, readBytes);
      }
    },
  };
}
