/**
 * The operations over HTTP, as one function from a `Request` to a `Response`, which Node 20, Deno,
 * Bun, workers and Hono all take. It adds no rule of its own: who may do what, and what waits for a
 * commitment, are the engine's.
 *
 * @module
 */

import type { Engine, Outcome, RefusalCode } from './engine.ts';
import { operationsOf } from './operations.ts';
import type { Schema } from './schema.ts';

/** How requests over HTTP are told apart, and their limits. */
export interface HttpOptions {
  /**
   * The key this request speaks for, once its proof is checked (a session, a signed header), or
   * `null` for a caller who gave none. The engine judges what that key may do.
   */
  readonly keyOf: (request: Request) => Promise<string | null> | string | null;
  /** The path the operations sit under, such as `/api`. None by default. */
  readonly base?: string;
  /** The longest body read, in bytes. One mebibyte by default. */
  readonly maxBytes?: number;
}

type HttpCode =
  RefusalCode | 'not-signed-in' | 'no-such-operation' | 'not-a-post' | 'not-json' | 'too-long';

const STATUS: Readonly<Record<HttpCode, number>> = {
  'bad-request': 400,
  'not-signed-in': 401,
  'not-allowed': 403,
  'not-a-signer': 403,
  'no-such-operation': 404,
  'not-held': 404,
  'not-a-post': 405,
  forked: 409,
  deleted: 410,
  'outside-close': 409,
  'conflicting-commitments': 409,
  'already-attested': 409,
  'too-long': 413,
  'not-json': 415,
  'no-seal-rule': 422,
};

/** The status an outcome travels under. The body is the outcome itself, whatever the status. */
export function statusOf(o: Outcome): number {
  switch (o.kind) {
    case 'response':
      return 200;
    case 'effect':
      return 201;
    case 'effects':
      return o.records.length > 0 ? 201 : 200;
    // The answer needs something the server lacks, and the body says what would settle it.
    case 'deferral':
      return 409;
    case 'refusal':
      return STATUS[o.code];
  }
}

// Answers are about people, so no cache on the way may keep one.
const reply = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });

const refuse = (code: HttpCode, reason: string, headers?: Record<string, string>): Response =>
  reply(STATUS[code], { kind: 'refusal', code, reason }, headers);

/** The body as text, or `null` once it is longer than `max` bytes, reading no further. */
async function bodyWithin(request: Request, max: number): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** Serves the engine's operations: `POST {base}/{concept}/{operation}` with the arguments as JSON. */
export function httpHandler<S extends Schema>(
  engine: Engine<S>,
  options: HttpOptions,
): (request: Request) => Promise<Response> {
  const { keyOf, base = '', maxBytes = 1024 * 1024 } = options;
  const operations = new Map(operationsOf(engine.schema).map((o) => [base + o.path, o]));
  return async (request) => {
    const { pathname } = new URL(request.url);
    const operation = operations.get(pathname);
    if (!operation) return refuse('no-such-operation', `no operation at ${pathname}`);
    if (request.method !== 'POST')
      return refuse('not-a-post', 'an operation is a POST', { allow: 'POST' });
    // Asked for by name, so that a form on another site cannot send one with this caller's cookies.
    const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') return refuse('not-json', 'send application/json');
    const key = await keyOf(request);
    if (key === null) return refuse('not-signed-in', 'this request speaks for no key');
    let args: unknown;
    try {
      const text = await bodyWithin(request, maxBytes);
      if (text === null) return refuse('too-long', `the body is over ${maxBytes} bytes`);
      args = text === '' ? {} : JSON.parse(text);
    } catch {
      return refuse('bad-request', 'the body is no JSON');
    }
    const { op, concept } = operation;
    const outcome = await engine.run(key, { op, concept, args });
    return reply(statusOf(outcome), outcome);
  };
}
