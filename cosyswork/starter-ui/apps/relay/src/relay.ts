/**
 * A relay, for a computer that stays on. Two devices that cannot reach each other meet here, and it keeps
 * one sealed letter from each sender for a device that is off. It can read none of it. It does learn who
 * talks to whom, when, and how much. On the open internet, run it behind HTTPS.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { digest, isSigned, requestSchema, STILL_HERE_MS } from '@app/sync/relay';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';

const MAX_LETTER = 8 * 1024 * 1024;
const MAX_SENDERS = 200;
const MAX_READERS = 1_000;
const MAX_WAITING_BYTES = 4 * 1024 * 1024;
const FILE = /^([0-9a-f]{64})\.(\d+)$/;
const wait = (ms: number) => new Promise((next) => setTimeout(next, ms));

export interface RelayOptions {
  readonly port: number;
  /** Where the letters are kept. */
  readonly folder: string;
  /** The keys of the devices it serves, or null for any that ask, which is for trying it out. */
  readonly serves: readonly string[] | null;
}

export async function openRelay({ port, folder, serves }: RelayOptions) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const waiting = new Map<string, WebSocket>();
  let sent = Date.now();

  const isServed = (key: string) => serves === null || serves.includes(key);
  // A letter's file is named sender.number, and a later one has a higher number.
  const lettersFor = (reader: string) => {
    try {
      return readdirSync(join(folder, reader)).flatMap((file) => {
        const found = FILE.exec(file);
        return found ? [{ file, from: found[1]! }] : [];
      });
    } catch {
      return [];
    }
  };

  async function serve(socket: WebSocket): Promise<void> {
    const say = (message: object) => socket.send(JSON.stringify(message));
    const heard: { data: RawData; isBinary: boolean }[] = [];
    let wanted: ((message: { data: RawData; isBinary: boolean } | null) => void) | null = null;
    const listen = (data: RawData, isBinary: boolean) => {
      if (wanted) wanted({ data, isBinary });
      else heard.push({ data, isBinary });
      wanted = null;
      // Nobody needs to say much before they are answered.
      if (heard.length > 4) socket.terminate();
    };
    const next = async () => {
      const message = heard.shift() ?? (socket.readyState !== socket.OPEN ? null
        : await Promise.race([new Promise<{ data: RawData; isBinary: boolean } | null>((resolve) => (wanted = resolve)), wait(60_000).then(() => null)]));
      if (message === null) throw new Error('gone');
      return message;
    };
    socket.on('message', listen);
    socket.on('close', () => wanted?.(null));

    const nonce = randomBytes(24).toString('base64');
    say({ nonce });
    const request = requestSchema.parse(JSON.parse(String((await next()).data)));
    if (request.do !== 'meet' && !isSigned(nonce, request)) return say({ no: 'the signature is not right' });
    if (!isServed(request.do === 'leave' || request.do === 'meet' ? request.to : request.key)) return say({ no: 'this relay does not serve that device' });

    if (request.do === 'wait') {
      waiting.get(request.key)?.close();
      waiting.set(request.key, socket);
      say({ waiting: true });
      const still = setInterval(() => say({ still: true }), STILL_HERE_MS);
      const leave = () => {
        clearInterval(still);
        if (waiting.get(request.key) === socket) waiting.delete(request.key);
      };
      socket.once('close', leave).once('met', leave);
      return new Promise((done) => socket.once('close', () => done()));
    }

    if (request.do === 'meet') {
      // Someone who has just been met takes a moment to wait again.
      for (let tries = 0; tries < 20 && !waiting.has(request.to); tries += 1) await wait(100);
      const other = waiting.get(request.to);
      if (!other || socket.readyState !== socket.OPEN) return say({ no: 'they are not here' });
      other.emit('met');
      for (const [from, to] of [[socket, other], [other, socket]] as const) {
        from.removeAllListeners('message');
        from.on('message', (data, isBinary) => {
          to.send(data, { binary: isBinary }, () => from.isPaused && from.resume());
          if (to.bufferedAmount > MAX_WAITING_BYTES) from.pause();
        });
        from.on('close', () => to.close());
        from.send(JSON.stringify({ met: true }));
      }
      return new Promise((done) => socket.once('close', () => done()));
    }

    if (request.do === 'leave') {
      const held = lettersFor(request.to);
      const old = held.filter(({ from }) => from === request.key);
      if (old.length === 0 && held.length >= MAX_SENDERS) return say({ no: 'their mailbox is full' });
      if (held.length === 0 && readdirSync(folder).length >= MAX_READERS) return say({ no: 'this relay is full' });
      say({ ready: true });
      const { data, isBinary } = await next();
      const letter = Uint8Array.from(data as Buffer);
      if (!isBinary || digest(letter) !== request.digest) return say({ no: 'the letter is not the one that was signed for' });
      mkdirSync(join(folder, request.to), { recursive: true, mode: 0o700 });
      sent = Math.max(sent + 1, Date.now());
      const at = join(folder, request.to, `${request.key}.${sent}`);
      writeFileSync(`${at}.partial`, letter, { mode: 0o600 });
      renameSync(`${at}.partial`, at);
      for (const { file } of old) rmSync(join(folder, request.to, file), { force: true });
      return say({ kept: true });
    }

    for (const { file } of lettersFor(request.key)) {
      let letter: Buffer;
      try {
        letter = readFileSync(join(folder, request.key, file));
      } catch {
        continue; // a newer one took its place a moment ago, and is there the next time
      }
      say({ letter: file });
      socket.send(letter);
      const { done } = JSON.parse(String((await next()).data));
      if (done === file) rmSync(join(folder, request.key, file), { force: true });
    }
    say({ end: true });
  }

  const server = new WebSocketServer({ port, maxPayload: MAX_LETTER });
  server.on('connection', (socket) => {
    socket.on('error', () => socket.terminate());
    serve(socket).catch(() => {}).finally(() => socket.close());
  });
  await new Promise<void>((done, fail) => server.once('listening', done).once('error', fail));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((done) => {
        for (const socket of server.clients) socket.terminate();
        server.close(() => done());
      }),
  };
}
