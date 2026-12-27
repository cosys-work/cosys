/**
 * Connections over TCP, for devices that can reach each other: one network, a VPN, or a public
 * address. Each side opens with the key it claims. Nothing here proves the claim; `runSession` does,
 * and it encrypts what follows. To cross home routers, put `piroh` behind this same interface.
 */
import { connect as dial, createServer, type AddressInfo, type Socket } from 'node:net';

import { hexToBytes } from '@cosys/crypto';
import { PeerStreamError, type PeerStream } from '@cosys/peer';

export type Purpose = 'sync' | 'pair';
const MAGIC = 'cosy1';
const HELLO_BYTES = MAGIC.length + 1 + 32;
const QUIET_MS = 30_000;

/** Reads each side's hello, then hands over the stream. The connection ends if it takes too long. */
async function greet(socket: Socket, localKey: string, purpose: Purpose | null) {
  socket.setNoDelay(true);
  socket.setTimeout(QUIET_MS, () => socket.destroy(new PeerStreamError('the connection went quiet')));
  let failure: Error | null = null;
  socket.on('error', (error) => (failure ??= error));
  const chunks = socket.iterator({ destroyOnReturn: false });
  const send = (bytes: Uint8Array) =>
    new Promise<void>((done, fail) => {
      if (socket.destroyed || socket.writableEnded) return fail(failure ?? new PeerStreamError('the connection is closed'));
      socket.write(Uint8Array.from(bytes), (error) => (error ? fail(error) : done()));
    });
  const hello = (as: Purpose) => send(Buffer.concat([Buffer.from(MAGIC + as[0]), hexToBytes(localKey)]));

  if (purpose) await hello(purpose);
  let held = Buffer.alloc(0);
  while (held.length < HELLO_BYTES) {
    const { value, done } = await chunks.next();
    if (done) throw new PeerStreamError('the connection ended before it began');
    held = Buffer.concat([held, value]);
  }
  const asked = { s: 'sync', p: 'pair' }[String.fromCharCode(held[MAGIC.length]!)] as Purpose | undefined;
  if (held.subarray(0, MAGIC.length).toString() !== MAGIC || !asked || (purpose && purpose !== asked))
    throw new PeerStreamError('the other side does not speak this protocol');
  if (!purpose) await hello(asked);

  let rest: Buffer | null = held.subarray(HELLO_BYTES);
  const stream: PeerStream = {
    remoteKey: Uint8Array.from(held.subarray(MAGIC.length + 1, HELLO_BYTES)),
    path: () => 'direct',
    send,
    finish: () => new Promise<void>((done) => (socket.destroyed ? done() : socket.end(() => done()))),
    async *receive() {
      if (rest?.length) yield Uint8Array.from(rest);
      rest = null;
      for (;;) {
        const { value, done } = await chunks.next();
        if (done) return;
        yield Uint8Array.from(value);
      }
    },
    async close() {
      // What was sent is still on its way, so end politely and let the other side finish reading.
      if (!socket.writableEnded) socket.end();
      socket.setTimeout(2_000, () => socket.destroy());
      socket.resume();
    },
  };
  return { stream, purpose: asked };
}

export async function connect(localKey: string, to: { host: string; port: number }, purpose: Purpose): Promise<PeerStream> {
  const socket = dial({ ...to, allowHalfOpen: true });
  try {
    await new Promise<void>((done, fail) => {
      socket.once('connect', done).once('error', fail);
      socket.setTimeout(5_000, () => fail(new PeerStreamError(`no answer from ${to.host}:${to.port}`)));
    });
    socket.removeAllListeners('timeout');
    return (await greet(socket, localKey, purpose)).stream;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

export interface Listener {
  readonly port: number;
  close(): Promise<void>;
}
export async function listen(
  localKey: string, port: number, answer: (stream: PeerStream, purpose: Purpose) => Promise<void>,
): Promise<Listener> {
  const open = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
    greet(socket, localKey, null)
      .then(({ stream, purpose }) => answer(stream, purpose))
      .catch(() => socket.destroy());
  });
  server.maxConnections = 64;
  await new Promise<void>((done, fail) => server.once('error', fail).listen(port, done));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        for (const socket of open) socket.destroy();
      }),
  };
}
