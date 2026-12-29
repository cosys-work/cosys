/**
 * A WebSocket as `@cosys/peer` wants its streams. Each side opens with the key it claims. Nothing here
 * proves the claim: `runSession` does, and it encrypts what follows, so a relay in between learns nothing.
 */
import type { Wire } from '@app/contract';
import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { concatBytes, utf8 } from '@cosys/crypto/bytes';
import { PeerStreamError, type PeerStream } from '@cosys/peer';

export type Purpose = 'sync' | 'pair';
const HELLO = { sync: utf8('cosy2s'), pair: utf8('cosy2p') };
/** Says "I will send nothing further" without hanging up, which a WebSocket has no way to do. */
const END = 'end';

export function within<T>(ms: number, work: Promise<T>, late: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const alarm = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(late)), ms);
  });
  return Promise.race([work, alarm]).finally(() => clearTimeout(timer));
}

/** Greets the other side, and gives the stream with what they want. `purpose` is null for the side that answers. */
export async function greet(wire: Wire, localKey: string, purpose: Purpose | null) {
  const hello = (as: Purpose) => wire.send(concatBytes([HELLO[as], hexToBytes(localKey)]));
  try {
    if (purpose) await hello(purpose);
    const said = await within(10_000, wire.next(), 'the other side went quiet');
    const starts = (as: Purpose) => said instanceof Uint8Array && said.length === 38 && HELLO[as].every((byte, at) => said[at] === byte);
    const asked = starts('sync') ? 'sync' : starts('pair') ? 'pair' : null;
    if (!asked || (purpose && purpose !== asked)) throw new PeerStreamError('the other side does not speak this protocol');
    if (!purpose) await hello(asked);
    const remoteKey = Uint8Array.from((said as Uint8Array).subarray(6));
    let ended = false;
    const stream: PeerStream = {
      remoteKey,
      path: () => 'unknown',
      send: (bytes) => wire.send(bytes),
      async finish() {
        if (!ended) await wire.send(END);
        ended = true;
      },
      async *receive() {
        for (;;) {
          const message = await wire.next();
          if (message === null || message === END) return;
          if (typeof message === 'string') throw new PeerStreamError('the other side does not speak this protocol');
          yield message;
        }
      },
      async close() {
        // What was sent may still be on its way, so let the other side finish reading and hang up first.
        await stream.finish().catch(() => {});
        setTimeout(() => wire.close(), 2_000);
      },
    };
    return { stream, purpose: asked, from: bytesToHex(remoteKey) } as const;
  } catch (error) {
    wire.close();
    throw error;
  }
}
