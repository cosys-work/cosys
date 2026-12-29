import { bytesToHex, ed25519 } from './deps.js';
import { deriveTransportSeed } from './identity.js';
import { relayAccessToken, withRelayAccess } from './relay-access.js';
import { PeerStreamError, } from './transport.js';
/** How many addresses a stream reports for the known-address book (PLAN M58-7 (c)). */
const KNOWN_MAX = 4;
/** The label `deriveTransportSeed` separates the iroh key under (ADR-14 §2). */
export const IROH_TRANSPORT_LABEL = 'iroh/v1';
/** The seed the endpoint binds with. Exported so the tests can assert what crossed the FFI. */
export function irohTransportSeed(identity) {
    return deriveTransportSeed(identity, IROH_TRANSPORT_LABEL);
}
/**
 * The endpoint id this identity binds as, without binding anything.
 *
 * An iroh endpoint id is an Ed25519 public key in lowercase hex, so it is computable here. The
 * directory record can carry it before the native module has loaded, and a test can check the
 * two agree.
 */
export function irohEndpointId(identity) {
    return bytesToHex(ed25519.getPublicKey(irohTransportSeed(identity)));
}
/**
 * A desk's own endpoint seed (ADR-35 §4, PLAN M51-4). Every computer of a clinic holds the same
 * clinic key, so `irohTransportSeed` gives them all one endpoint id; desks that talk to each other
 * need one each. The device id goes into the label, so each desk's key is its own and still
 * derived from the clinic key, and the roster row the clinic key signs is what binds it.
 */
export function irohDeskSeed(identity) {
    return deriveTransportSeed(identity, `${IROH_TRANSPORT_LABEL}/desk/${identity.deviceId}`);
}
/** The endpoint id a desk binds as (`irohDeskSeed`), without binding anything. */
export function irohDeskEndpointId(identity) {
    return bytesToHex(ed25519.getPublicKey(irohDeskSeed(identity)));
}
/** A copy that owns its whole buffer, because the FFI takes an `ArrayBuffer`, not a view. */
function toArrayBuffer(bytes) {
    return bytes.slice().buffer;
}
function asPath(path) {
    return path === 'direct' || path === 'relay' ? path : 'unknown';
}
/**
 * A native failure, renamed for the session.
 *
 * `runSession` records an interrupted session's `reason` as the error's **name**, and the
 * generated errors carry the Rust message, which can include an address. ADR-03 rule 8 keeps key
 * material out of logs, and there is no reason for an address to be in one either.
 */
function streamError(what) {
    return new PeerStreamError(what);
}
async function withTimeout(work, ms, what, onTimeout) {
    let timer;
    const expiry = new Promise((_, reject) => {
        timer = setTimeout(() => {
            onTimeout?.();
            reject(streamError(`${what} took longer than ${ms} ms`));
        }, ms);
    });
    try {
        return await Promise.race([work, expiry]);
    }
    finally {
        clearTimeout(timer);
    }
}
function refuse(connection) {
    try {
        connection.close();
    }
    catch {
        // Already closed by the other side.
    }
}
function wrapStream(remoteKey, connection, stream, readBytes) {
    return {
        remoteKey,
        path: () => {
            try {
                return asPath(connection.path());
            }
            catch {
                return 'unknown';
            }
        },
        reach: () => {
            try {
                const addresses = connection.remoteAddresses?.() ?? [];
                return addresses.length === 0
                    ? null
                    : { endpointId: connection.remoteEndpointId(), addresses: addresses.slice(0, KNOWN_MAX) };
            }
            catch {
                return null;
            }
        },
        async send(bytes) {
            try {
                await stream.send(toArrayBuffer(bytes));
            }
            catch {
                throw streamError('the connection dropped while sending');
            }
        },
        async finish() {
            try {
                await stream.finish();
            }
            catch {
                throw streamError('the connection dropped while finishing');
            }
        },
        async *receive() {
            for (;;) {
                let chunk;
                try {
                    chunk = await stream.receive(readBytes);
                }
                catch {
                    throw streamError('the connection dropped while receiving');
                }
                if (chunk === undefined)
                    return;
                if (chunk.byteLength > 0)
                    yield new Uint8Array(chunk);
            }
        },
        async close() {
            try {
                await stream.close();
            }
            catch {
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
export function dialTarget(endpointId, addresses = [], relays = []) {
    const at = addresses.length === 0 ? endpointId : `${endpointId}/${addresses.join(',')}`;
    // Where she listens (PLAN M58-6), after a space: the native side dials only relays it was bound
    // with, and with none named, its home.
    return [at, ...relays.filter((url) => url !== '' && !/\s/.test(url))].join(' ');
}
/** The endpoint id a dial target names, without its addresses. */
export function targetEndpointId(target) {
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
export function relayLine(ours, listening, token) {
    const signed = token?.startsWith('p2.') === true;
    // A clinic's desk token goes to ours and to a site's relay, named with its pin, which admits its
    // own clinic's desks (ADR-38 §4; PLAN M58-4 (c)); never to an operator's.
    const desk = token?.startsWith('d1.') === true;
    const site = (url) => desk && url.includes('#pin=');
    // Each relay of ours takes the build's token (ADR-15 §9 as amended 2026-12-28).
    const pool = listening?.pool ?? { homes: [ours], all: [ours] };
    const isOurs = (url) => pool.all.includes(url);
    // A paired person's device knows its people by their ids, and is shown no token (PLAN M58-16).
    const offered = listening?.offered ?? [];
    const tokenFor = (url) => !offered.includes(url) && (isOurs(url) || signed || site(url)) ? token : null;
    const usable = (url) => url !== '' && !/\s/.test(url);
    const asked = listening ?? { home: ours, operators: [], dialOnly: [] };
    const downgraded = !isOurs(asked.home) && !signed && !site(asked.home);
    const settled = downgraded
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
    const alsoHome = (settled.alsoHome ?? []).filter((url) => usable(url) && url !== settled.home &&
        (isOurs(url) || offered.includes(url) || signed || site(url)));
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
function withoutAlsoHome({ alsoHome: _, ...rest }) {
    return rest;
}
export async function createIrohTransport(options) {
    const dialTimeoutMs = options.dialTimeoutMs ?? 10_000;
    const streamTimeoutMs = options.streamTimeoutMs ?? 10_000;
    const readBytes = options.readBytes ?? 64 * 1024;
    // The token is for this endpoint's own id, which is computable before binding.
    const ownId = options.desk === true ? irohDeskEndpointId(options.identity) : irohEndpointId(options.identity);
    // An empty relay URL is no relay (ADR-35 §6): the endpoint reaches only the addresses a dial
    // names, and there is no relay to present a token to.
    const token = options.relayUrl === ''
        ? null
        : options.relayToken !== undefined
            ? await options.relayToken(ownId)
            : options.relayAccess == null
                ? null
                : relayAccessToken(options.relayAccess, ownId);
    const settled = options.relayUrl === '' ? null : relayLine(options.relayUrl, options.listening, token);
    const relayUrl = settled?.line ?? '';
    const endpoint = options.endpoint ??
        (await options.binding.PeerEndpoint.bind(toArrayBuffer(options.desk === true ? irohDeskSeed(options.identity) : irohTransportSeed(options.identity)), relayUrl));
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
            if (target === null)
                throw streamError('the peer has published no direct address');
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            let connection;
            try {
                connection = await withTimeout(endpoint.connect(target, controller ? { signal: controller.signal } : undefined), dialTimeoutMs, 'the dial', () => controller?.abort());
            }
            catch (error) {
                if (error instanceof PeerStreamError)
                    throw error;
                throw streamError('the peer could not be reached');
            }
            // TLS authenticated *an* endpoint. This is the check that it is the one the peer's own
            // signed record named, and not merely something that answered at that address.
            if (connection.remoteEndpointId() !== targetEndpointId(target)) {
                refuse(connection);
                throw streamError('the endpoint that answered is not the one the peer published');
            }
            let stream;
            try {
                stream = await connection.openBi();
            }
            catch {
                throw streamError('the connection would not open a stream');
            }
            return wrapStream(remoteKey, connection, stream, readBytes);
        },
        async *accept() {
            while (!closed) {
                let connection;
                try {
                    connection = await endpoint.accept();
                }
                catch {
                    // The endpoint was closed, which is how listening stops.
                    return;
                }
                let identityKey;
                try {
                    identityKey = await options.identify(connection.remoteEndpointId());
                }
                catch {
                    identityKey = null;
                }
                // Not somebody this account paired with. Closed rather than dropped: a dropped object is
                // freed when the garbage collector gets to it, and until then the dialler would sit
                // waiting for a handshake that is never coming.
                if (identityKey === null) {
                    refuse(connection);
                    continue;
                }
                let stream;
                try {
                    stream = await withTimeout(connection.acceptBi(), streamTimeoutMs, 'the stream');
                }
                catch {
                    refuse(connection);
                    continue;
                }
                yield wrapStream(identityKey, connection, stream, readBytes);
            }
        },
        async close() {
            if (closed)
                return;
            closed = true;
            try {
                await endpoint.close();
            }
            catch {
                // Already closed.
            }
        },
    };
}
/** A pairing carrier over a bound endpoint, or null for one that has no pairing protocol (a desk's). */
export function createIrohPairingCarrier(endpoint, options = {}) {
    const { connectPairing, acceptPairing, setPairingOpen } = endpoint;
    if (connectPairing === undefined || acceptPairing === undefined || setPairingOpen === undefined)
        return null;
    const dialTimeoutMs = options.dialTimeoutMs ?? 10_000;
    const readBytes = options.readBytes ?? 1024;
    const hex = (id) => Uint8Array.from(id.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
    return {
        endpointId: endpoint.endpointId(),
        addresses: () => [...(endpoint.localAddresses?.() ?? [])],
        open: (open) => setPairingOpen.call(endpoint, open),
        async dial(session) {
            let connection;
            try {
                connection = await withTimeout(connectPairing.call(endpoint, dialTarget(session.endpoint, session.addresses)), dialTimeoutMs, 'the pairing dial');
            }
            catch {
                throw streamError('the inviter could not be reached');
            }
            let stream;
            try {
                stream = await connection.openBi();
            }
            catch {
                refuse(connection);
                throw streamError('the pairing session would not open a stream');
            }
            return wrapStream(hex(connection.remoteEndpointId()), connection, stream, readBytes);
        },
        async *accept() {
            for (;;) {
                let connection;
                try {
                    connection = await acceptPairing.call(endpoint);
                }
                catch {
                    return;
                }
                let stream;
                try {
                    stream = await withTimeout(connection.acceptBi(), 10_000, 'the pairing stream');
                }
                catch {
                    refuse(connection);
                    continue;
                }
                yield wrapStream(hex(connection.remoteEndpointId()), connection, stream, readBytes);
            }
        },
    };
}
