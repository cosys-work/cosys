/**
 * Writes `signed.json`: signed records that every implementation of PenLog must judge alike. Also
 * `content.json`: the bytes that an entity and a body are sealed as.
 * Run it only when one of these forms changes, since each run makes new keys and so new records:
 *
 *     npx tsx packages/penlog/vectors/make.ts
 */

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { bytesToHex, hexToBytes, sha256Bytes, signingPublicKey } from '@cosys/crypto';
import { fromBase64, toBase64 } from '@cosys/crypto/base64';
import type { Rec } from '@cosys/meta';
import { canonicalJson, COMMITMENT } from '@cosys/prismql';

import { encodeTile, memoryEngine, memoryVault, signerOf } from '../src/index.ts';
import { contentBytes } from '../src/kernel/content.ts';
import { Log } from '../src/kernel/log.ts';
import { SealedLog, type Draft } from '../src/kernel/sealed.ts';
import { signedId, type Signer } from '../src/kernel/signed.ts';
import { anything } from '../src/testing.ts';

// Ed25519's points, for signatures no library will make. Never for a real key: nothing here is
// constant in time.
const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const mod = (x: bigint, m = P): bigint => ((x % m) + m) % m;
function power(b: bigint, e: bigint): bigint {
  let out = 1n;
  for (let x = mod(b), n = e; n > 0n; n >>= 1n, x = mod(x * x)) if (n & 1n) out = mod(out * x);
  return out;
}
const inverse = (x: bigint): bigint => power(x, P - 2n);
const D = mod(-121665n * inverse(121666n));
type Point = readonly [bigint, bigint];
function add([x1, y1]: Point, [x2, y2]: Point): Point {
  const t = mod(D * x1 * x2 * y1 * y2);
  return [mod((x1 * y2 + x2 * y1) * inverse(1n + t)), mod((y1 * y2 + x1 * x2) * inverse(1n - t))];
}
function times(k: bigint, p: Point): Point {
  let out: Point = [0n, 1n];
  for (let x = p, n = k; n > 0n; n >>= 1n, x = add(x, x)) if (n & 1n) out = add(out, x);
  return out;
}
const BASE: Point = [
  15112221349535400772501151409588531511454012693041857206046113283949847762202n,
  46316835694926478169428394003475163141307993866256225615783033603165251855960n,
];
/** The point of order 2, which a cofactored check does not see. */
const SMALL: Point = [0n, P - 1n];
const bytesOf = (n: bigint): Uint8Array =>
  hexToBytes(n.toString(16).padStart(64, '0')).reverse() as Uint8Array;
const numberOf = (b: Uint8Array): bigint => BigInt(`0x${bytesToHex(b.slice().reverse())}`);
const encoded = ([x, y]: Point): Uint8Array => bytesOf(y | ((x & 1n) << 255n));
const sha512 = (...xs: readonly Uint8Array[]): Uint8Array =>
  new Uint8Array(createHash('sha512').update(Buffer.concat(xs)).digest());

const secretOf = (name: string): Uint8Array => sha256Bytes(new TextEncoder().encode(name));

/** Signs correctly, but with a point of small order added to the signature's first half. */
function crooked(secret: Uint8Array): Signer {
  const author = signingPublicKey(secret);
  const half = sha512(secret).slice(0, 32);
  half[0] = (half[0] as number) & 248;
  half[31] = ((half[31] as number) & 127) | 64;
  const a = numberOf(half);
  return {
    author: bytesToHex(author),
    sign: (message) => {
      const k = mod(numberOf(sha512(secret, message)), L);
      const r = encoded(add(times(k, BASE), SMALL));
      const s = mod(k + mod(numberOf(sha512(r, author, message)), L) * a, L);
      return new Uint8Array([...r, ...bytesOf(s)]);
    },
  };
}

/** A key of order 1. Anyone can sign as it, so a door should never let it write. */
const nobody: Signer = {
  author: `01${'00'.repeat(31)}`,
  sign: () => new Uint8Array(64).fill(1, 0, 1),
};
/** The same, with the first half written in a way that is not the shortest. */
const nobodyLong: Signer = {
  author: nobody.author,
  sign: () => new Uint8Array([0xee, ...new Uint8Array(30).fill(0xff), 0x7f, ...new Uint8Array(32)]),
};

/**
 * Every record a log stores while `work` and `later` run, with what was signed. It has the keys that were held
 * between the two, since a move closes a record to its old owner.
 */
async function written(
  signer: Signer,
  work: (log: SealedLog) => Promise<void>,
  later: (log: SealedLog) => Promise<void> = async () => undefined,
) {
  const engine = memoryEngine();
  const messages = new Map<string, Uint8Array>();
  const log = await SealedLog.open({
    content: anything,
    engine,
    vault: memoryVault(),
    door: () => null,
    signer: {
      author: signer.author,
      sign: async (message) => {
        const signature = await signer.sign(message);
        messages.set(signedId(message, signature), message);
        return signature;
      },
    },
  });
  const stored = new Log({ engine, door: () => null });
  await work(log);
  const keys = await log.keys((await stored.scan({})).map((r) => r.id));
  const opened = new Map((await log.scan({})).map((r) => [r.id, r]));
  await later(log);
  const records = await stored.scan({});
  return records.map((record) => {
    const key = keys.get(record.id);
    const message = messages.get(record.id);
    const plain = opened.get(record.id);
    return {
      record,
      ...(message && { message: bytesToHex(message) }),
      ...(key && { key: bytesToHex(key), opens: { entity: plain?.entity, body: plain?.body } }),
    };
  });
}

const draft = (stamp: number, more: Partial<Draft> = {}): Draft => ({
  concept: 'note@1',
  stamp,
  entity: 'thing:1',
  refs: [],
  body: { text: 'a note' },
  ...more,
});

const ana = signerOf(secretOf('penlog vectors: ana'));
const bina = signerOf(secretOf('penlog vectors: bina'));

let first = '';
const added = async (log: SealedLog): Promise<void> => {
  [first = ''] = await log.append([
    draft(1),
    draft(0, { entity: '', body: null }),
    draft(-1, {
      entity: 'वस्तु:१',
      body: { text: 'नमस्ते "\\\n\u0001', at: [1.5, -0.25, 1e21, 1e-7] },
    }),
    draft(Number.MAX_SAFE_INTEGER, {
      body: {
        long: 'x'.repeat(200),
        deep: { b: [true, null], a: {} },
        v: Array.from({ length: 24 }, (_, i) => (i - 12) / 8),
      },
    }),
  ]);
  await log.append([
    draft(2, {
      refs: [
        { role: 'supersedes', target: first },
        { role: 'about', target: 'z' },
        { role: 'about', target: 'a' },
      ],
    }),
  ]);
};
const good = await written(ana, added, async (log) => {
  await log.move([first], { stamp: 3, to: bina.author });
  const open = {
    concept: COMMITMENT,
    author: ana.author,
    stamp: 4,
    entity: 'close:x',
    refs: [],
    body: { kind: 'close', name: 'x' },
  };
  const id = bytesToHex(sha256Bytes(new TextEncoder().encode(canonicalJson(open))));
  await log.store.append([{ ...open, id }]);
});
const redaction = await written(ana, async (log) => {
  await log.redact(await log.append([draft(5)]), { stamp: 6 });
});

const sealed = (good.find((x) => x.record.stamp === 1) as (typeof good)[number]).record;
const move = (redaction.find((x) => x.record.concept === 'key-move@1') as (typeof good)[number])
  .record;
const other = (good.find((x) => x.record.stamp === 2) as (typeof good)[number]).record;
const message = hexToBytes(good.find((x) => x.record === sealed)?.message ?? '');
const body = sealed.body as Record<string, string>;
const signature = fromBase64(body['signature'] as string);
/** The record with another signature, and the id that would go with it. */
const resigned = (bytes: Uint8Array): Rec => ({
  ...sealed,
  id: signedId(message, bytes),
  body: { ...body, signature: toBase64(bytes) },
});
const flipped = signature.slice();
flipped[0] = (flipped[0] as number) ^ 1;

const refused: { name: string; record: Rec }[] = [
  { name: 'another author', record: { ...sealed, author: bina.author } },
  { name: 'an author that is no key', record: { ...sealed, author: 'ana' } },
  { name: 'an author in capitals', record: { ...sealed, author: sealed.author.toUpperCase() } },
  { name: 'another stamp', record: { ...sealed, stamp: 7 } },
  { name: 'another concept', record: { ...sealed, concept: 'note@2' } },
  { name: 'an open entity', record: { ...sealed, entity: 'thing:1' } },
  { name: 'one more ref', record: { ...sealed, refs: [{ role: 'about', target: 'a' }] } },
  { name: 'refs in another order', record: { ...other, refs: [...other.refs].reverse() } },
  { name: 'another id', record: { ...sealed, id: 'f'.repeat(64) } },
  {
    name: 'the content of another record',
    record: { ...sealed, body: { ...body, '@sealed': (other.body as typeof body)['@sealed'] } },
  },
  {
    name: 'the key hash of another record',
    record: { ...sealed, body: { ...body, key: (other.body as typeof body)['key'] } },
  },
  { name: 'a field nobody signed', record: { ...sealed, body: { ...body, more: 1 } } },
  {
    name: 'no signature',
    record: { ...sealed, body: { '@sealed': body['@sealed'], key: body['key'] } },
  },
  { name: 'a signature with one bit turned', record: resigned(flipped) },
  { name: 'a signature of 63 bytes', record: resigned(signature.slice(0, 63)) },
  {
    name: 'base64 without its padding',
    record: { ...sealed, body: { ...body, signature: body['signature']?.replace(/=+$/, '') } },
  },
  {
    // s + L gives the same point, so only a check of the range refuses it.
    name: 'a second half above the order of the group',
    record: resigned(
      new Uint8Array([...signature.slice(0, 32), ...bytesOf(numberOf(signature.slice(32)) + L)]),
    ),
  },
  {
    name: 'a move to nobody made a move to someone',
    record: { ...move, body: { ...(move.body as object), to: bina.author } },
  },
  { name: 'a move that names no step', record: { ...move, refs: move.refs.slice(0, 1) } },
];

const odd = [];
for (const [name, signer] of [
  [
    'a first half with a part of small order, which OpenSSL and ed25519-dalek refuse',
    crooked(secretOf('penlog vectors: odd')),
  ],
  ['a key of order 1, which a strict check refuses', nobody],
  ['a key of order 1, and a first half that is not written the shortest way', nobodyLong],
] as const)
  odd.push(
    ...(await written(signer, async (log) => void (await log.append([draft(8)])))).map((x) => ({
      name,
      ...x,
    })),
  );

const inTile = good.map((x) => x.record).filter((r) => r.concept === 'note@1');
const tile = encodeTile(inTile);

writeFileSync(
  new URL('signed.json', import.meta.url),
  `${JSON.stringify(
    {
      about:
        'Signed records of PenLog, for every implementation. Take all of good and odd, refuse all of refused. A signature is judged by ZIP-215. message is what was signed, key opens the record, and tile holds the note@1 records of good.',
      good: [...good, ...redaction],
      odd,
      refused,
      tile: { id: tile.id, bytes: bytesToHex(tile.bytes), records: inTile.map((r) => r.id).sort() },
    },
    null,
    1,
  )}\n`,
);

const some = (n: number, f: (i: number) => number): number[] =>
  Array.from({ length: n }, (_, i) => f(i));
const contents: [string, unknown][] = [
  ['', null],
  ['वस्तु:१', { text: 'नमस्ते', few: [1, 2, 3] }],
  // One of each kind, at both ends of what it holds.
  ['u8', some(16, (i) => i * 17)],
  ['i16', { v: some(17, (i) => -32768 + i * 4095) }],
  ['i32', { v: [...some(15, (i) => i), 2147483647, -2147483648] }],
  ['f32', { v: some(384, (i) => Math.fround(Math.sin(i))) }],
  [
    'f64',
    { v: [...some(15, (i) => i / 10), 1e21, 5e-324, 9007199254740991, 18446744073709552000] },
  ],
  // Fifteen stay in the JSON, and so does a list that holds anything else.
  ['short', { v: some(15, (i) => i), w: [...some(20, (i) => i), null] }],
  [
    'nested',
    {
      b: [some(16, () => 0), { 'x.y': some(16, () => 1.5) }],
      10: some(16, (i) => i),
      9: some(16, (i) => -i),
    },
  ],
  // What fills a block of 64 bytes, and one byte more.
  ...[52, 53].map((n): [string, unknown] => ['', 'x'.repeat(n)]),
];
writeFileSync(
  new URL('content.json', import.meta.url),
  `${JSON.stringify(
    contents.map(([entity, given]) => {
      const body: unknown = JSON.parse(canonicalJson(given));
      return { entity, body, bytes: bytesToHex(contentBytes(entity, body)) };
    }),
  )}\n`,
);
