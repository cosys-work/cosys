/**
 * A mailbox for devices that are off. It keeps one sealed letter from each sender to each person it
 * serves, and can open none of them. It does learn who writes to whom, when, and how much.
 *
 * Every letter covers all the reader was missing when it was written, so the latest replaces the one
 * before and the mailbox cannot fill up. Run it behind HTTPS if it is on the open internet.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { hexToBytes, sign, verifySignature } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';

import type { Device } from './rows.ts';

const MAX_LETTER = 8 * 1024 * 1024;
const MAX_SENDERS = 200;
const MAX_SKEW_MS = 5 * 60_000;
const KEY = /^[0-9a-f]{64}$/;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const claim = (method: string, path: string, time: string, body: Uint8Array) =>
  new TextEncoder().encode(['cosy-mailbox/1', method, path, time, digest(body)].join('\n'));

/** Who signed this request, or null. */
function signer(request: IncomingMessage, body: Uint8Array): { key: string; time: number } | null {
  const [key, time, signature] = ['x-key', 'x-time', 'x-signature'].map((name) => String(request.headers[name] ?? ''));
  if (!KEY.test(key!) || !/^\d{1,15}$/.test(time!) || Math.abs(Date.now() - Number(time)) > MAX_SKEW_MS) return null;
  try {
    const good = verifySignature(fromBase64(signature!), claim(request.method!, request.url!, time!, body), hexToBytes(key!));
    return good ? { key: key!, time: Number(time) } : null;
  } catch {
    return null;
  }
}

async function bodyOf(request: IncomingMessage): Promise<Buffer | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > MAX_LETTER) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** Serves mail for the devices named in `serves`, by key. Letters are files in `folder`. */
export async function serveMailbox(folder: string, serves: readonly string[], port: number) {
  for (const key of serves) {
    if (!KEY.test(key)) throw new Error(`${key} is not a device's key`);
    mkdirSync(join(folder, key), { recursive: true, mode: 0o700 });
  }
  // A letter's file is named sender.time.
  const letters = (reader: string) =>
    readdirSync(join(folder, reader))
      .map((file) => ({ file, from: file.slice(0, 64), time: Number(file.slice(65)) }))
      .filter(({ from, time }) => KEY.test(from) && Number.isSafeInteger(time));

  async function handle(request: IncomingMessage): Promise<{ status: number; body?: Uint8Array | string }> {
    const [, reader = '', file, ...more] = request.url!.split('/');
    if (more.length > 0 || !serves.includes(reader)) return { status: 404 };
    const body = await bodyOf(request);
    if (body === null) return { status: 413 };
    const who = signer(request, body);
    if (who === null) return { status: 401 };

    if (request.method === 'POST' && file === undefined) {
      const held = letters(reader);
      const last = held.filter(({ from }) => from === who.key);
      // An old request sent again must not put an old letter in the place of a newer one.
      if (last.some(({ time }) => time >= who.time)) return { status: 409 };
      if (last.length === 0 && held.length >= MAX_SENDERS) return { status: 507 };
      const at = join(folder, reader, `${who.key}.${who.time}`);
      writeFileSync(`${at}.partial`, body, { mode: 0o600 });
      renameSync(`${at}.partial`, at);
      for (const old of last) rmSync(join(folder, reader, old.file), { force: true });
      return { status: 204 };
    }
    if (who.key !== reader) return { status: 403 };
    if (request.method === 'GET' && file === undefined)
      return { status: 200, body: JSON.stringify(letters(reader).map((letter) => letter.file)) };
    const letter = letters(reader).find((held) => held.file === file);
    if (!letter) return { status: 404 };
    const at = join(folder, reader, letter.file);
    if (request.method === 'GET') return { status: 200, body: readFileSync(at) };
    if (request.method !== 'DELETE') return { status: 405 };
    rmSync(at, { force: true });
    return { status: 204 };
  }

  const server = createServer((request, response) => {
    handle(request)
      .catch(() => ({ status: 500, body: undefined }))
      .then(({ status, body }) => {
        if (status === 413) response.setHeader('connection', 'close');
        response.writeHead(status).end(body);
      });
  });
  await new Promise<void>((done, fail) => server.once('error', fail).listen(port, done));
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

/** The mailbox at `url` that holds the mail of `reader`, as `device` may use it. */
export function mailboxAt(device: Device, url: string, reader: string) {
  async function ask(method: string, file = '', body: Uint8Array = new Uint8Array()): Promise<Response> {
    const at = new URL(`/${reader}${file && `/${file}`}`, url);
    const time = String(Date.now());
    const response = await fetch(at, {
      method,
      headers: {
        'x-key': device.key, 'x-time': time,
        'x-signature': toBase64(sign(claim(method, at.pathname, time, body), device.seed)),
      },
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
      ...(method === 'POST' ? { body: Uint8Array.from(body) } : {}),
    });
    if (!response.ok) throw new Error(`the mailbox answered ${response.status}`);
    return response;
  }
  return {
    leave: async (letter: Uint8Array): Promise<void> => void (await ask('POST', '', letter)),
    list: async (): Promise<string[]> => (await ask('GET')).json(),
    read: async (file: string): Promise<Uint8Array> => new Uint8Array(await (await ask('GET', file)).arrayBuffer()),
    remove: async (file: string): Promise<void> => void (await ask('DELETE', file)),
  };
}
