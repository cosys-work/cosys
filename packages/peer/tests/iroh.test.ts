import { describe, expect, it } from 'vitest';

import { makeAttachments, makeEntries } from './fixtures.ts';
import { bytesToHex, ed25519, FULL_VIEW } from '../src/deps.ts';
import { identityFromSeed, type DeviceIdentity } from '../src/identity.ts';
import {
  createIrohPairingCarrier,
  createIrohTransport,
  dialTarget,
  targetEndpointId,
  irohDeskEndpointId,
  irohDeskSeed,
  irohEndpointId,
  irohTransportSeed,
  type IrohBiStream,
  type IrohBinding,
  type IrohConnection,
  type IrohEndpoint,
  type IrohTransport,
} from '../src/iroh.ts';
import { answerPairing, dialPairing } from '../src/pairing-session.ts';
import { parseRelayAccessKey } from '../src/relay-access.ts';
import type { Listening } from '../src/relay-order.ts';
import { admitAny, runSession } from '../src/session.ts';
import { chunksOf, createMemoryStore } from '../src/store.ts';
import { PeerStreamError } from '../src/transport.ts';

/**
 * The iroh transport, over a fake of the generated binding.
 *
 * The fake is shaped like what `uniffi-bindgen-react-native` generates, not like the loopback:
 * `receive(max)` hands back at most `max` bytes and `undefined` at the peer's half-close, a
 * stream the dialler opens reaches the listener through `acceptBi`, and a connection knows the
 * endpoint id TLS would have authenticated. What it does not model is a network, which is the
 * crate's own host test (`crates/piroh`) and the handset's job.
 */

const identityOf = (seed: number, deviceId: string): DeviceIdentity =>
  identityFromSeed(deviceId, new Uint8Array(32).fill(seed));

const patient = identityOf(1, 'device-patient');
const daughter = identityOf(2, 'device-daughter');
const stranger = identityOf(9, 'device-stranger');

const RELAY = 'http://127.0.0.1:3340';

interface Pipe {
  push(bytes: Uint8Array): void;
  end(): void;
  fail(): void;
  read(max: number): Promise<ArrayBuffer | undefined>;
}

function pipe(): Pipe {
  const queue: Uint8Array[] = [];
  let ended = false;
  let failed = false;
  let wake: (() => void) | null = null;
  const notify = () => {
    const resume = wake;
    wake = null;
    resume?.();
  };
  return {
    push(bytes) {
      queue.push(bytes);
      notify();
    },
    end() {
      ended = true;
      notify();
    },
    fail() {
      failed = true;
      notify();
    },
    async read(max) {
      for (;;) {
        if (failed) throw new Error('connection lost: application closed');
        const head = queue[0];
        if (head !== undefined) {
          if (head.length <= max) {
            queue.shift();
            return head.slice().buffer as ArrayBuffer;
          }
          queue[0] = head.subarray(max);
          return head.slice(0, max).buffer as ArrayBuffer;
        }
        if (ended) return undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };
}

interface FakeNetwork {
  readonly binding: IrohBinding;
  /** Every secret key that crossed the fake FFI, in order. */
  readonly secrets: Uint8Array[];
  readonly relays: string[];
  /** Every dial target, as the native `connect` received it. */
  readonly targets: string[];
  /** Endpoints that never answer a dial, as a phone with the app closed does not. */
  readonly silent: Set<string>;
  /** Connections the listener side closed explicitly. */
  closed: number;
}

function fakeNetwork(): FakeNetwork {
  const endpoints = new Map<
    string,
    { incoming: (connection: IrohConnection) => void; pairing: (connection: IrohConnection) => boolean }
  >();
  const network: FakeNetwork = {
    secrets: [],
    relays: [],
    targets: [],
    silent: new Set(),
    closed: 0,
    binding: {
      PeerEndpoint: {
        async bind(secretKey, relayUrl) {
          const secret = new Uint8Array(secretKey);
          network.secrets.push(secret);
          network.relays.push(relayUrl);
          const id = bytesToHex(ed25519.getPublicKey(secret));

          const waiting: IrohConnection[] = [];
          let wakeAccept: ((connection: IrohConnection | null) => void) | null = null;
          let isClosed = false;

          // The pairing protocol's own queue, admitted only while an invite is open (ADR-18 §4.6).
          const pairings: IrohConnection[] = [];
          let wakePairing: ((connection: IrohConnection | null) => void) | null = null;
          let pairingOpen = false;

          endpoints.set(id, {
            incoming(connection) {
              const resume = wakeAccept;
              wakeAccept = null;
              if (resume !== null) resume(connection);
              else waiting.push(connection);
            },
            pairing(connection) {
              if (!pairingOpen) return false;
              const resume = wakePairing;
              wakePairing = null;
              if (resume !== null) resume(connection);
              else pairings.push(connection);
              return true;
            },
          });

          const endpoint: IrohEndpoint = {
            endpointId: () => id,
            async connect(target, options) {
              network.targets.push(target);
              // A target may carry the addresses the peer is at (`dialTarget`); the id is before them.
              const nodeId = targetEndpointId(target);
              const remote = endpoints.get(nodeId);
              if (remote === undefined || network.silent.has(nodeId)) {
                // A dial to a phone that is not listening waits until something gives up.
                await new Promise<never>((_, reject) => {
                  options?.signal.addEventListener('abort', () => reject(new Error('aborted')));
                });
              }
              return connectPair(id, nodeId, remote!.incoming);
            },
            async connectPairing(target) {
              network.targets.push(target);
              const nodeId = target.split('/')[0]!;
              const remote = endpoints.get(nodeId);
              if (remote === undefined) throw new Error('the peer could not be reached');
              let admitted = true;
              const connection = connectPair(id, nodeId, (theirs) => {
                admitted = remote.pairing(theirs);
              });
              if (!admitted) throw new Error('the peer could not be reached: not open');
              return connection;
            },
            setPairingOpen(open) {
              pairingOpen = open;
            },
            async acceptPairing() {
              if (isClosed) throw new Error('the endpoint was closed');
              const ready = pairings.shift();
              if (ready !== undefined) return ready;
              const next = await new Promise<IrohConnection | null>((resolve) => {
                wakePairing = resolve;
              });
              if (next === null) throw new Error('the endpoint was closed');
              return next;
            },
            localAddresses: () => ['192.0.2.10:4433'],
            async accept() {
              if (isClosed) throw new Error('the endpoint was closed');
              const ready = waiting.shift();
              if (ready !== undefined) return ready;
              const next = await new Promise<IrohConnection | null>((resolve) => {
                wakeAccept = resolve;
              });
              if (next === null) throw new Error('the endpoint was closed');
              return next;
            },
            async close() {
              isClosed = true;
              endpoints.delete(id);
              const resume = wakeAccept;
              wakeAccept = null;
              resume?.(null);
              const pairingResume = wakePairing;
              wakePairing = null;
              pairingResume?.(null);
            },
          };
          return endpoint;
        },
      },
    },
  };

  function connectPair(
    fromId: string,
    toId: string,
    deliver: (connection: IrohConnection) => void,
  ): IrohConnection {
    const outbound = pipe();
    const inbound = pipe();
    let pendingAccept: ((stream: IrohBiStream) => void) | null = null;
    let offered: IrohBiStream | null = null;

    const streamOf = (write: Pipe, read: Pipe): IrohBiStream => ({
      async send(bytes) {
        write.push(new Uint8Array(bytes));
      },
      receive: (max) => read.read(max),
      async finish() {
        write.end();
      },
      async close() {},
    });

    const breakBoth = () => {
      outbound.fail();
      inbound.fail();
    };

    const listenerSide: IrohConnection = {
      async openBi() {
        throw new Error('the listener does not open streams in this protocol');
      },
      async acceptBi() {
        if (offered !== null) return offered;
        return new Promise<IrohBiStream>((resolve) => {
          pendingAccept = resolve;
        });
      },
      path: () => 'direct',
      remoteEndpointId: () => fromId,
      close() {
        network.closed += 1;
        breakBoth();
      },
    };

    const diallerSide: IrohConnection = {
      async openBi() {
        const stream = streamOf(outbound, inbound);
        const theirs = streamOf(inbound, outbound);
        if (pendingAccept !== null) pendingAccept(theirs);
        else offered = theirs;
        return stream;
      },
      async acceptBi() {
        throw new Error('the dialler does not accept streams in this protocol');
      },
      path: () => 'relay',
      remoteEndpointId: () => toId,
      close: breakBoth,
    };

    deliver(listenerSide);
    return diallerSide;
  }

  return network;
}

/** Two paired devices: each resolves and identifies the other, and nobody else. */
async function pairOver(network: FakeNetwork, readBytes?: number): Promise<[IrohTransport, IrohTransport]> {
  const directory = new Map<string, string>([
    [bytesToHex(patient.publicKey), irohEndpointId(patient)],
    [bytesToHex(daughter.publicKey), irohEndpointId(daughter)],
  ]);
  const byEndpoint = new Map([...directory].map(([identity, endpoint]) => [endpoint, identity]));
  const options = (identity: DeviceIdentity, partner: DeviceIdentity) => ({
    binding: network.binding,
    identity,
    relayUrl: RELAY,
    readBytes,
    dialTimeoutMs: 200,
    async resolve(key: Uint8Array) {
      return directory.get(bytesToHex(key)) ?? null;
    },
    async identify(endpointId: string) {
      // Only the one peer this device paired with.
      return byEndpoint.get(endpointId) === bytesToHex(partner.publicKey) ? partner.publicKey : null;
    },
  });
  return Promise.all([
    createIrohTransport(options(patient, daughter)),
    createIrohTransport(options(daughter, patient)),
  ]);
}

describe('the relays an endpoint binds with (PLAN M58-3, M58-6)', () => {
  const OPERATOR = 'https://relay-a.localhost';
  const OTHER = 'https://relay-b.localhost';
  const bound = async (options: { listening?: Listening; token?: string | null; relayUrl?: string }) => {
    const network = fakeNetwork();
    const transport = await createIrohTransport({
      binding: network.binding,
      identity: patient,
      relayUrl: options.relayUrl ?? RELAY,
      relayToken: async () => options.token ?? null,
      listening: options.listening,
      resolve: async () => null,
      identify: async () => null,
    });
    return { line: network.relays[0]!, settled: transport.listening };
  };
  const atOperator: Listening = { home: OPERATOR, operators: ['np-a'], dialOnly: [OTHER, RELAY] };

  it('binds with its one home, then a lone bar and the relays it only dials through', async () => {
    expect((await bound({ listening: atOperator, token: 'p2.pass' })).line.replace(/\?relay_token=p2\.pass/g, '')).toBe(
      `${OPERATOR} | ${OTHER} ${RELAY}`,
    );
    expect((await bound({})).line).toBe(RELAY);
  });

  it('gives ours the build\'s token, and an operator\'s relay a signed pass and nothing else (call O3)', async () => {
    const { line, settled } = await bound({ listening: atOperator, token: 'p2.pass' });
    expect(line.split(' ')).toEqual([
      `${OPERATOR}?relay_token=p2.pass`,
      '|',
      `${OTHER}?relay_token=p2.pass`,
      `${RELAY}?relay_token=p2.pass`,
    ]);
    expect(settled).toEqual({ ...atOperator, downgraded: false });
  });

  it('listens at ours, naming no operator, when it holds no signed pass to show an operator (review of #698)', async () => {
    // A listed relay admits a phone by a p2 pass alone: bound there without one, nobody could reach it.
    for (const token of ['v1.r1.token', 'p1.pass', null]) {
      const { line, settled } = await bound({ listening: atOperator, token });
      expect(line).toBe(token === null ? RELAY : `${RELAY}?relay_token=${token}`);
      expect(settled).toEqual({ home: RELAY, operators: [], dialOnly: [], downgraded: true });
    }
  });

  it('keeps ours as a relay to dial without a pass for anyone else\'s', async () => {
    const atOurs: Listening = { home: RELAY, operators: [], dialOnly: [OPERATOR] };
    const { line, settled } = await bound({ listening: atOurs, token: 'v1.r1.token' });
    expect(line).toBe(`${RELAY}?relay_token=v1.r1.token`);
    expect(settled).toEqual({ ...atOurs, dialOnly: [], downgraded: false });
  });

  it('reaches no operator relay with no relay of its own (ADR-35 §6: empty is no relay)', async () => {
    expect((await bound({ relayUrl: '', listening: atOperator })).line).toBe('');
  });

  it('homes a desk on its site relay with its desk token, and keeps ours as a second home (PLAN M58-4 (c))', async () => {
    const SITE = 'https://site.localhost:7443#pin=cGlu';
    const atSite: Listening = { home: SITE, operators: [], dialOnly: [], alsoHome: [RELAY, OPERATOR] };
    const { line, settled } = await bound({ listening: atSite, token: 'd1.desk' });
    // The desk's token goes to the site and to ours, before the pin; an operator's relay is dropped.
    expect(line.split(' ')).toEqual([
      'https://site.localhost:7443?relay_token=d1.desk#pin=cGlu',
      `${RELAY}?relay_token=d1.desk`,
    ]);
    expect(settled).toEqual({ ...atSite, alsoHome: [RELAY], downgraded: false });
    // A desk token names no operator as home, and a site relay without its pin is not a site.
    expect((await bound({ listening: atOperator, token: 'd1.desk' })).settled?.downgraded).toBe(true);
    const unpinned = { ...atSite, home: 'https://site.localhost:7443' };
    expect((await bound({ listening: unpinned, token: 'd1.desk' })).line).toBe(`${RELAY}?relay_token=d1.desk`);
  });

  it('writes the relays a dial goes through after the id and addresses, and reads the id back', () => {
    expect(dialTarget('ab', [], [OPERATOR])).toBe(`ab ${OPERATOR}`);
    expect(dialTarget('ab', ['192.168.1.20:4433'], [OPERATOR, RELAY])).toBe(`ab/192.168.1.20:4433 ${OPERATOR} ${RELAY}`);
    expect(targetEndpointId(`ab/192.168.1.20:4433 ${OPERATOR}`)).toBe('ab');
    expect(targetEndpointId(`ab ${OPERATOR}`)).toBe('ab');
  });
});

describe('the iroh transport', () => {
  it('binds with the derived transport key, never the identity secret', async () => {
    const network = fakeNetwork();
    const transport = await createIrohTransport({
      binding: network.binding,
      identity: patient,
      relayUrl: RELAY,
      resolve: async () => null,
      identify: async () => null,
    });

    expect(network.secrets).toHaveLength(1);
    expect(bytesToHex(network.secrets[0]!)).toBe(bytesToHex(irohTransportSeed(patient)));
    expect(bytesToHex(network.secrets[0]!)).not.toBe(bytesToHex(patient.secretKey));
    expect(network.relays).toEqual([RELAY]);
    // What the directory will publish is what the endpoint actually bound as.
    expect(transport.endpointId).toBe(irohEndpointId(patient));
    expect(transport.endpointId).not.toBe(bytesToHex(patient.publicKey));
    // The session checks the handshake against this, and it is the identity.
    expect(bytesToHex(transport.localKey)).toBe(bytesToHex(patient.publicKey));
    await transport.close();
  });

  it('carries a whole session unchanged: rows both ways, attachments, both halves complete', async () => {
    const network = fakeNetwork();
    const [left, right] = await pairOver(network, 1000);

    const hers = makeEntries({ deviceId: patient.deviceId, count: 300 });
    const his = makeEntries({ deviceId: daughter.deviceId, count: 25, seed: 9 });
    const patientStore = createMemoryStore(hers);
    const daughterStore = createMemoryStore(his);
    for (const { meta, bytes } of makeAttachments(hers, { count: 3, bytesEach: 150_000 })) {
      await patientStore.putAttachment(meta, chunksOf(bytes));
    }

    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    const answered = (await incoming.next()).value;
    expect(bytesToHex(answered.remoteKey)).toBe(bytesToHex(patient.publicKey));
    expect(bytesToHex(dialled.remoteKey)).toBe(bytesToHex(daughter.publicKey));

    const [fromPatient, fromDaughter] = await Promise.all([
      runSession(dialled, { identity: patient, store: patientStore, view: FULL_VIEW, authors: true, admit: admitAny, isInitiator: true }),
      runSession(answered, { identity: daughter, store: daughterStore, view: FULL_VIEW, authors: true, admit: admitAny, isInitiator: false }),
    ]);

    expect(fromPatient.status).toBe('complete');
    expect(fromDaughter.status).toBe('complete');
    expect(daughterStore.rows.size).toBe(325);
    expect(patientStore.rows.size).toBe(325);
    expect(fromDaughter.received.attachments).toBe(3);
    expect(daughterStore.blobs.size).toBe(3);
    expect(fromPatient.path).toBe('relay');
    expect(fromDaughter.path).toBe('direct');
    // The view each side declared, which is what a caregiver's screen reads (ADR-18 §6).
    expect(fromDaughter.peerView).toBe('full');

    await Promise.all([left.close(), right.close()]);
  });

  it('refuses to dial a peer that has published no direct address', async () => {
    const network = fakeNetwork();
    const [left, right] = await pairOver(network);
    await expect(left.connect(stranger.publicKey)).rejects.toBeInstanceOf(PeerStreamError);
    await Promise.all([left.close(), right.close()]);
  });

  it('gives up on a dial within its budget, so the mailbox is not kept waiting', async () => {
    const network = fakeNetwork();
    const [left, right] = await pairOver(network);
    network.silent.add(irohEndpointId(daughter));

    const started = Date.now();
    await expect(left.connect(daughter.publicKey)).rejects.toBeInstanceOf(PeerStreamError);
    expect(Date.now() - started).toBeLessThan(2000);
    await Promise.all([left.close(), right.close()]);
  });

  it('closes a connection from anybody it has not paired with, and never hands it to a session', async () => {
    const network = fakeNetwork();
    const [, right] = await pairOver(network);
    const intruder = await createIrohTransport({
      binding: network.binding,
      identity: stranger,
      relayUrl: RELAY,
      async resolve() {
        return irohEndpointId(daughter);
      },
      identify: async () => null,
    });

    const accepted: unknown[] = [];
    const listening = (async () => {
      for await (const stream of right.accept()) accepted.push(stream);
    })();

    const stream = await intruder.connect(daughter.publicKey);
    await stream.send(new Uint8Array([1, 2, 3]));
    // The listener refused: the stranger's read fails rather than waiting for ever.
    await expect(stream.receive()[Symbol.asyncIterator]().next()).rejects.toBeInstanceOf(PeerStreamError);
    expect(network.closed).toBe(1);

    await right.close();
    await listening;
    expect(accepted).toHaveLength(0);
    await intruder.close();
  });

  it('refuses an answer from an endpoint other than the one the peer published', async () => {
    const network = fakeNetwork();
    const [left, right] = await pairOver(network);
    const decoy = await createIrohTransport({
      binding: network.binding,
      identity: stranger,
      relayUrl: RELAY,
      resolve: async () => null,
      identify: async () => null,
    });
    // A directory that pointed the patient at the stranger's endpoint while claiming the
    // daughter's would be caught by the session's signed handshake; the transport catches the
    // cheaper half first, which is that the key TLS authenticated is not the one resolved.
    const lying = await createIrohTransport({
      binding: {
        PeerEndpoint: {
          async bind(secret, relay) {
            const real = await network.binding.PeerEndpoint.bind(secret, relay);
            return {
              ...real,
              endpointId: () => real.endpointId(),
              async connect(nodeId, options) {
                const connection = await real.connect(nodeId, options);
                return { ...connection, remoteEndpointId: () => 'f'.repeat(64) };
              },
            };
          },
        },
      },
      identity: patient,
      relayUrl: RELAY,
      resolve: async () => decoy.endpointId,
      identify: async () => null,
    });

    await expect(lying.connect(daughter.publicKey)).rejects.toThrow(/not the one the peer published/);
    await Promise.all([left.close(), right.close(), decoy.close(), lying.close()]);
  });

  it('stops listening when it is closed', async () => {
    const network = fakeNetwork();
    const [, right] = await pairOver(network);
    const listening = (async () => {
      let count = 0;
      for await (const stream of right.accept()) {
        void stream;
        count += 1;
      }
      return count;
    })();
    await right.close();
    await expect(listening).resolves.toBe(0);
  });
});

describe('the clinic\'s own network, with no relay (ADR-35 §6; PLAN M51-2)', () => {
  it('binds with no relay when the URL is empty, and presents no token to the relay it does not have', async () => {
    const network = fakeNetwork();
    const access = parseRelayAccessKey(`r1=${'ab'.repeat(32)}`)!;
    const transport = await createIrohTransport({ binding: network.binding, identity: patient, relayUrl: '', relayAccess: access, resolve: async () => null, identify: async () => null });
    expect(network.relays).toEqual(['']);
    await transport.close();
  });

  it('dials the addresses a peer is known at, and still checks it is the endpoint that answered', async () => {
    const network = fakeNetwork();
    const daughterEndpoint = irohEndpointId(daughter);
    const options = (identity: DeviceIdentity, partner: DeviceIdentity, at: string | null) => ({
      binding: network.binding,
      identity,
      relayUrl: '',
      dialTimeoutMs: 200,
      resolve: async () => at,
      identify: async () => partner.publicKey,
    });
    const right = await createIrohTransport(options(daughter, patient, null));
    const left = await createIrohTransport(options(patient, daughter, dialTarget(daughterEndpoint, ['192.168.1.20:4433', '[fe80::1]:4433'])));
    const incoming = right.accept()[Symbol.asyncIterator]();
    const dialled = await left.connect(daughter.publicKey);
    await incoming.next();
    expect(network.targets).toEqual([`${daughterEndpoint}/192.168.1.20:4433,[fe80::1]:4433`]);
    expect(targetEndpointId(network.targets[0]!)).toBe(daughterEndpoint);
    expect(bytesToHex(dialled.remoteKey)).toBe(bytesToHex(daughter.publicKey));
    await left.close();
    await right.close();
  });

  it('writes an id alone as the bare id', () => {
    expect(dialTarget('ab')).toBe('ab');
    expect(targetEndpointId('ab')).toBe('ab');
  });
});

describe('a desk\'s own endpoint (ADR-35 §4; PLAN M51-4)', () => {
  it('uses an endpoint already bound, binding nothing (PLAN M51-6)', async () => {
    const network = fakeNetwork();
    const desk = identityFromSeed('clinic-device-A', new Uint8Array(32).fill(7));
    const bound = await network.binding.PeerEndpoint.bind(irohDeskSeed(desk).slice().buffer as ArrayBuffer, '');
    const before = network.secrets.length;
    const transport = await createIrohTransport({ binding: network.binding, identity: desk, relayUrl: '', desk: true, endpoint: bound, resolve: async () => null, identify: async () => null });
    expect(network.secrets).toHaveLength(before);
    expect(transport.endpointId).toBe(bound.endpointId());
    await transport.close();
  });

  it('binds as the desk\'s own seed when asked, and says where it is when the binding can (PLAN M51-9)', async () => {
    const network = fakeNetwork();
    const desk = identityFromSeed('clinic-device-A', new Uint8Array(32).fill(7));
    const transport = await createIrohTransport({ binding: network.binding, identity: desk, relayUrl: '', desk: true, resolve: async () => null, identify: async () => null });
    expect(bytesToHex(network.secrets[0]!)).toBe(bytesToHex(irohDeskSeed(desk)));
    expect(transport.endpointId).toBe(irohDeskEndpointId(desk));
    // The fake binding, like a phone's, says nothing about its addresses.
    expect(await transport.addresses()).toEqual([]);
    await transport.close();
  });

  const seed = new Uint8Array(32).fill(7);
  const deskA = identityFromSeed('clinic-device-A', seed);
  const deskB = identityFromSeed('clinic-device-B', seed);

  it('gives each computer of one clinic its own endpoint, apart from the clinic\'s', () => {
    expect(irohEndpointId(deskA)).toBe(irohEndpointId(deskB));
    expect(irohDeskEndpointId(deskA)).not.toBe(irohDeskEndpointId(deskB));
    expect(irohDeskEndpointId(deskA)).not.toBe(irohEndpointId(deskA));
  });

  it('is the public key of the seed it binds with, and the same every time', () => {
    expect(irohDeskEndpointId(deskA)).toBe(bytesToHex(ed25519.getPublicKey(irohDeskSeed(deskA))));
    expect(irohDeskEndpointId(identityFromSeed('clinic-device-A', seed))).toBe(irohDeskEndpointId(deskA));
    expect(irohDeskEndpointId(deskA)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('the pairing carrier (ADR-18 §4.6; PLAN M59-2)', () => {
  const frame = { secret: '44'.repeat(16), joiner: bytesToHex(daughter.publicKey), nonce: '66'.repeat(16) };

  async function carriers(network: FakeNetwork) {
    const bind = async (identity: DeviceIdentity) => {
      const endpoint = await network.binding.PeerEndpoint.bind(
        irohTransportSeed(identity).slice().buffer as ArrayBuffer,
        RELAY,
      );
      return createIrohPairingCarrier(endpoint, { dialTimeoutMs: 200 })!;
    };
    return { inviter: await bind(patient), joiner: await bind(daughter) };
  }

  it('carries the dial and the reveal on the pairing protocol, while the invite is open', async () => {
    const network = fakeNetwork();
    const { inviter, joiner } = await carriers(network);
    inviter.open(true);
    const served = (async () => {
      for await (const stream of inviter.accept()) {
        return answerPairing(stream, async () => ({ kind: 'reveal', nonce: '77'.repeat(16) }));
      }
      return null;
    })();
    const stream = await joiner.dial({ endpoint: inviter.endpointId, addresses: inviter.addresses() });
    expect(await dialPairing(stream, { endpoint: inviter.endpointId }, frame)).toEqual({
      kind: 'reveal',
      nonce: '77'.repeat(16),
    });
    expect(await served).toEqual(frame);
    // A QR's addresses ride in the dial target; nothing else is dialled.
    expect(network.targets).toEqual([`${inviter.endpointId}/192.0.2.10:4433`]);
  });

  it('is refused once the invite is no longer shown', async () => {
    const network = fakeNetwork();
    const { inviter, joiner } = await carriers(network);
    await expect(joiner.dial({ endpoint: inviter.endpointId, addresses: [] })).rejects.toThrow(
      /could not be reached/,
    );
  });

  it('is absent on an endpoint with no pairing protocol, a desk’s', () => {
    const endpoint = {
      endpointId: () => 'ab'.repeat(32),
      connect: async () => {
        throw new Error('unused');
      },
      accept: async () => {
        throw new Error('unused');
      },
      close: async () => {},
    } satisfies IrohEndpoint;
    expect(createIrohPairingCarrier(endpoint)).toBeNull();
  });
});
