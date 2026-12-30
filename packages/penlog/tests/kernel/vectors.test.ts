import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { fromBase64 } from '@cosys/crypto/base64';
import type { Rec } from '@cosys/meta';
import { canonicalJson } from '@cosys/prismql';
import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { encrypted, memoryRemote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { isSigned, signedId, type NativeCheck } from '../../src/kernel/signed.ts';
import { decodeTile, encodeTile } from '../../src/kernel/tile.ts';
import { memoryVault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';

interface Vector {
  readonly name?: string;
  readonly record: Rec;
  readonly message?: string;
  readonly key?: string;
  readonly opens?: { readonly entity: string; readonly body: unknown };
}
const { good, odd, refused, tile } = JSON.parse(
  readFileSync(new URL('../../vectors/signed.json', import.meta.url), 'utf8'),
) as {
  good: Vector[];
  odd: Vector[];
  refused: Vector[];
  tile: { id: string; bytes: string; records: string[] };
};

const read = <T>(name: string): T =>
  JSON.parse(readFileSync(new URL(`../../vectors/${name}`, import.meta.url), 'utf8')) as T;
const texts = read<{ json: string; canonical: string }[]>('text.json');
const rust = read<Vector[]>('rust.json');

const mailbox = read<Record<'key' | 'tile' | 'bytes' | 'name' | 'sealed', string>>('mailbox.json');

const door = (): null => null;
const byOpenSSL: NativeCheck = (signature, message, publicKey) => {
  const der = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKey]);
  return verify(
    null,
    message,
    createPublicKey({ key: der, format: 'der', type: 'spki' }),
    signature,
  );
};
const signatureOf = (r: Rec): Uint8Array => fromBase64((r.body as { signature: string }).signature);
/** A log that was sent this one record by another device. */
async function sent(record: Rec, nativeCheck?: NativeCheck) {
  const remote = memoryRemote();
  const from = new Log({ engine: memoryEngine(), door });
  await from.append([record]);
  await from.push(remote);
  const log = await SealedLog.open({
    content: anything,
    engine: memoryEngine(),
    vault: memoryVault(),
    door,
    ...(nativeCheck && { nativeCheck }),
  });
  return { log, pulled: await log.pull(remote) };
}

// A failure here means the signed form changed. Records already written would then be refused, and so
// would those of `cosys-penlog`. Make new vectors only if that is meant.
describe('the vectors of signed records', () => {
  it('are taken, named by what was signed, and opened with their key', async () => {
    expect(good.filter((x) => x.key)).toHaveLength(5);
    for (const { record, message, key, opens } of [...good, ...odd]) {
      const { log, pulled } = await sent(record);
      expect([record.id, pulled]).toMatchObject([record.id, { taken: 1, refused: [] }]);
      if (message) expect(signedId(hexToBytes(message), signatureOf(record))).toBe(record.id);
      if (!key) continue;
      expect((await log.accept(new Map([[record.id, hexToBytes(key)]]))).taken).toBe(1);
      expect(await log.scan({ ids: [record.id] })).toEqual([{ ...record, ...opens }]);
    }
  });

  it('are refused when they should be, each for itself', async () => {
    expect(refused).toHaveLength(19);
    for (const { name, record } of refused)
      expect([name, (await sent(record)).pulled]).toMatchObject([
        name,
        { taken: 0, refused: [{}] },
      ]);
  });

  it('hold signatures that OpenSSL refuses, so a library cannot be swapped unseen', () => {
    const openssl = ({ record, message }: Vector): boolean =>
      byOpenSSL(signatureOf(record), hexToBytes(message as string), hexToBytes(record.author));
    expect(good.filter((x) => x.message).every(openssl)).toBe(true);
    // Which of them it refuses depends on its version: 3.5.10 takes the second. One is enough to tell.
    expect(odd.map(openssl)).toContain(false);
  });

  it('are written in the same text, which ids are hashes of', () => {
    expect(texts.length).toBeGreaterThan(20);
    for (const { json, canonical } of texts)
      expect(canonicalJson(JSON.parse(json))).toBe(canonical);
  });

  it('that Rust made are taken and opened here', async () => {
    expect(rust).toHaveLength(5);
    for (const { record, key, opens } of rust) {
      const { log, pulled } = await sent(record);
      expect([record.id, pulled]).toMatchObject([record.id, { taken: 1, refused: [] }]);
      if (!key) continue;
      await log.accept(new Map([[record.id, hexToBytes(key)]]));
      expect(await log.scan({ ids: [record.id] })).toEqual([{ ...record, ...opens }]);
    }
  });

  it('make the same tile, byte for byte', () => {
    const theirTile = decodeTile(hexToBytes(tile.bytes));
    const records = theirTile.ids.map((_, at) => theirTile.record(at));
    expect(records.map((r) => r.id).sort()).toEqual(tile.records);
    expect(encodeTile(records).id).toBe(tile.id);
    const theirs = good.map((x) => x.record).filter((r) => tile.records.includes(r.id));
    expect(encodeTile(theirs).id).toBe(tile.id);
  });
});

describe('a native check', () => {
  it('changes nothing of what is taken and refused', async () => {
    let yes = 0;
    const nativeCheck: NativeCheck = (...given) => {
      const answer = byOpenSSL(...given);
      if (answer) yes++;
      return answer;
    };
    for (const { record } of [...good, ...odd, ...rust])
      expect((await sent(record, nativeCheck)).pulled).toMatchObject({ taken: 1, refused: [] });
    expect(yes).toBeGreaterThan(5);
    for (const { name, record } of refused)
      expect([name, (await sent(record, nativeCheck)).pulled]).toMatchObject([
        name,
        { taken: 0, refused: [{}] },
      ]);
  });

  it('that throws or refuses everything is only slower', async () => {
    const throws = (): boolean => {
      throw new Error('no such algorithm');
    };
    for (const nativeCheck of [throws, () => false])
      for (const { record } of [...good, ...odd])
        expect((await sent(record, nativeCheck)).pulled).toMatchObject({ taken: 1 });
  });

  it('by OpenSSL says yes to nothing that ZIP-215 refuses, for the oddest keys there are', () => {
    // Every way to write a point of small order: as a key, and as the first half of a signature.
    const ff = 'ff'.repeat(30);
    const c7 = 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03';
    const e8 = '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc';
    const points = [
      ...['00', '01'].flatMap((a) => ['00', '80'].map((z) => a + '00'.repeat(30) + z)),
      ...['ec', 'ed', 'ee'].flatMap((a) => ['7f', 'ff'].map((z) => a + ff + z)),
      ...[`${c7}7a`, `${c7}fa`, `${e8}05`, `${e8}85`],
    ].map(hexToBytes);
    expect(points).toHaveLength(14);
    let taken = 0;
    for (const key of points)
      for (const point of points)
        for (let n = 0; n < 4; n++) {
          const signature = new Uint8Array(64);
          signature.set(point);
          const message = Uint8Array.of(n);
          const rule = isSigned(bytesToHex(key), message, signature);
          if (rule) taken++;
          expect(isSigned(bytesToHex(key), message, signature, byOpenSSL)).toBe(rule);
          expect(rule || !byOpenSSL(signature, message, key)).toBe(true);
        }
    expect(taken).toBeGreaterThan(0);
  });
});

it('seals a tile for a mailbox as the Rust crate does', async () => {
  const under = memoryRemote();
  await encrypted(under, hexToBytes(mailbox.key)).put(mailbox.tile, hexToBytes(mailbox.bytes));
  expect(await under.list()).toEqual([mailbox.name]);
  expect(bytesToHex((await under.get(mailbox.name)) as Uint8Array)).toBe(mailbox.sealed);
});
