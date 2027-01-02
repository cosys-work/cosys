import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CBOR, type CborArray, type CborObject } from '@cosys/cbor';
import { randomKey, seal, sha256Bytes, sha256Hex } from '@cosys/crypto';
import { toBase64 } from '@cosys/crypto/base64';
import { gen, mulberry32, PenError, type Rec } from '@cosys/meta';
import { canonicalJson, COMMITMENT } from '@cosys/prismql';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';

import { contentBytes } from '../../src/kernel/content.ts';
import { memoryEngine, type Engine } from '../../src/kernel/engine.ts';
import { Log } from '../../src/kernel/log.ts';
import { memoryRemote } from '../../src/kernel/remote.ts';
import { KEY_MOVE, SealedLog, SIGNATURE, type Content, type Draft } from '../../src/kernel/sealed.ts';
import { messageOf, signedId, signerOf } from '../../src/kernel/signed.ts';
import { decodeTile, packTile, tileId } from '../../src/kernel/tile.ts';
import { encryptedVault, memoryVault, sqlVault, vaultSql, type Vault } from '../../src/kernel/vault.ts';
import { anything } from '../../src/testing.ts';

const root = mkdtempSync(join(tmpdir(), 'penlog-vault-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const draft = (n: number, more: Partial<Draft> = {}): Draft => ({
  concept: 'reading@1',
  stamp: n,
  entity: 'sensor:sita',
  refs: [],
  body: { n, place: 'Rooftop' },
  ...more,
});
const door = (): null => null;
const signerNamed = (name: string) => signerOf(sha256Bytes(new TextEncoder().encode(name)));
const ana = signerNamed('ana').author;
const opened = (
  engine: Engine = memoryEngine(),
  vault: Vault = memoryVault(),
  name = 'ana',
  member?: (who: string, owner: string) => boolean,
) =>
  SealedLog.open({
    content: anything,
    engine,
    vault,
    signer: signerNamed(name),
    door,
    shapes: { 'reading@1': { n: 'int' } },
    ...(member && { member }),
  });
/** What `log` says of these records when another device sends them. */
const send = async (log: SealedLog, records: readonly Rec[]) => {
  const remote = memoryRemote();
  const from = new Log({ engine: memoryEngine(), door });
  await from.append(records);
  await from.push(remote);
  return log.pull(remote);
};
const all = { concepts: ['reading@1'] };
const bodies = async (log: SealedLog) =>
  (await log.scan(all)).sort((a, b) => a.stamp - b.stamp).map((r) => r.body);
/** The names that a record's own key may have: its id, and the one it is made under before there is a record. */
const namesOf = (author: string, keys: ReadonlyMap<string, Uint8Array>): string[] =>
  [...keys].flatMap(([id, key]) => [id, `key ${author} ${sha256Hex(key)}`]);
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

function fileVault(path: string): { vault: Vault; close: () => void } {
  const db = new Database(path, { timeout: 50 });
  for (const s of vaultSql()) db.exec(s);
  const vault = sqlVault({
    run: async (text, params) => {
      const s = db.prepare(text);
      return s.reader ? (s.all(...params) as Record<string, unknown>[]) : (s.run(...params), []);
    },
  });
  return { vault, close: () => db.close() };
}

describe('a sealed log', () => {
  it('stores no entity and no body, and gives both back to who holds the key', async () => {
    const engine = memoryEngine();
    const log = await opened(engine);
    const [a] = await log.append([draft(1), draft(2, { entity: 'p:hari' })]);
    const bytes = (await engine.range('')).map(([k, v]) => k + Buffer.from(v).toString('latin1'));
    for (const secret of ['sita', 'hari', 'Rooftop'])
      expect(bytes.some((x) => x.includes(secret))).toBe(false);
    expect(await log.scan({ entities: ['sensor:sita'] })).toEqual([
      { ...draft(1), author: ana, id: a },
    ]);
    expect(await log.scan({ ...all, ranges: { n: [2, null] } })).toHaveLength(1);
    expect(await log.scan({ ids: [a as string], entities: ['p:hari'] })).toEqual([]);
  });

  it('gives equal drafts different records of one length, so neither can be guessed', async () => {
    const engine = memoryEngine();
    const log = await opened(engine);
    const ids = await log.append([
      draft(1),
      draft(1),
      draft(1, { body: { n: 1, place: 'Patan' } }),
    ]);
    expect(new Set(ids).size).toBe(3);
    const stored = await new Log({ engine, door }).scan(all);
    expect(new Set(stored.map((r) => JSON.stringify(r.body).length)).size).toBe(1);
  });

  it('refuses whatever its author did not sign, however it was altered', async () => {
    const engine = memoryEngine();
    const log = await opened(engine);
    const [id = '', other = ''] = await log.append([draft(1), draft(1)]);
    await log.move([id], { stamp: 2, to: 'archive' });
    const body = { kind: 'close', name: 'x' };
    const open = { concept: COMMITMENT, author: ana, stamp: 3, entity: 'close:x', refs: [], body };
    const close = { ...open, id: sha256Hex(new TextEncoder().encode(canonicalJson(open))) };
    await log.store.append([close]);
    const stored = await new Log({ engine, door }).scan({});
    expect(stored).toHaveLength(5);
    const mallory = signerNamed('mallory');
    const elsewhere = await opened(memoryEngine(), memoryVault(), 'mallory');
    for (const r of stored) {
      expect((await send(elsewhere, [r])).refused).toEqual([]);
      const fields = r.body as Record<string, unknown>;
      const twin = stored.find((x) => x.id === other)?.body as Record<string, unknown>;
      const signature = Buffer.from(await mallory.sign(new Uint8Array(3))).toString('base64');
      const bad: Rec[] = [
        { ...r, author: mallory.author },
        { ...r, author: 'ana' },
        { ...r, stamp: r.stamp + 1 },
        { ...r, entity: 'sensor:sita' },
        { ...r, concept: r.concept === 'reading@1' ? 'note@1' : 'reading@1' },
        { ...r, refs: [...r.refs, { role: 'x', target: 'y' }] },
        { ...r, id: 'f'.repeat(64) },
        { ...r, body: { ...fields, more: 1 } },
        { ...r, body: { ...fields, signature } },
        { ...r, body: { ...fields, signature: 'AA==' } },
        ...(r.id === id
          ? [
              { ...r, body: { ...fields, '@sealed': twin['@sealed'] } },
              { ...r, body: { ...fields, key: twin['key'] } },
              // Another spelling of the same bytes.
              { ...r, body: { ...fields, signature: String(fields['signature']).slice(0, -2) } },
            ]
          : []),
        ...(r.concept === KEY_MOVE ? [{ ...r, body: { ...fields, to: null } }] : []),
      ];
      const reader = await SealedLog.open({
        content: anything,
        engine: memoryEngine(),
        vault: memoryVault(),
        door,
      });
      for (const x of bad) expect([x, (await send(reader, [x])).refused.length]).toEqual([x, 1]);
      expect(await reader.scan({})).toEqual([]);
    }
  });

  it('does not count a commitment until the signature of its author has come', async () => {
    const engine = memoryEngine();
    const log = await opened(engine);
    const open = {
      concept: COMMITMENT,
      author: ana,
      stamp: 3,
      entity: 'close:x',
      refs: [],
      body: { kind: 'close', name: 'x' },
    };
    const close = { ...open, id: sha256Hex(new TextEncoder().encode(canonicalJson(open))) };
    const reader = await opened(memoryEngine(), memoryVault(), 'mallory');
    // Anyone can write a commitment in another's name, and anyone can sign it as themselves.
    expect((await send(reader, [close])).refused).toEqual([]);
    await expect(reader.store.append([close])).rejects.toThrow('its own author');
    expect(await reader.store.scan({ concepts: [COMMITMENT] })).toEqual([]);
    expect((await reader.parts([COMMITMENT])).flatMap((p) => p.rows)).toEqual([]);
    await log.store.append([close]);
    const signatures = await new Log({ engine, door }).scan({ concepts: [SIGNATURE] });
    const { mark, addedSince } = reader.store as Required<typeof reader.store>;
    const before = await mark();
    await send(reader, signatures);
    expect(await reader.store.scan({ concepts: [COMMITMENT] })).toEqual([close]);
    // It came earlier, and is shown only now.
    expect(await addedSince(before)).toContainEqual(close);
    expect(await addedSince(await mark())).toEqual([]);
  });

  it('writes nothing without a signer, or with one that has another key', async () => {
    const engine = memoryEngine();
    const reader = await SealedLog.open({ content: anything, engine, vault: memoryVault(), door });
    await expect(reader.append([draft(1)])).rejects.toThrow('nobody signs');
    const signer = { ...signerNamed('mallory'), author: ana };
    const liar = await SealedLog.open({
      content: anything,
      engine,
      vault: memoryVault(),
      signer,
      door,
    });
    await expect(liar.append([draft(1)])).rejects.toThrow('did not sign it');
    const log = await opened(engine);
    for (const bad of [{ concept: KEY_MOVE }, { concept: COMMITMENT }, { body: { '@sealed': 1 } }])
      await expect(log.append([draft(1, bad)])).rejects.toThrow(PenError);
    await expect(
      log.append([draft(1), draft(2, { refs: [{ role: 'a', target: '\ud800' }] })]),
    ).rejects.toThrow('whole characters');
    expect(await engine.range('')).toEqual([]);
  });

  it('refuses a record whose body is no object, and goes on with the rest', async () => {
    const good = await opened();
    await good.append([draft(1)]);
    for (const concept of ['reading@1', KEY_MOVE, SIGNATURE, COMMITMENT])
      for (const body of [null, 'x', 1, [], [null]]) {
        const remote = memoryRemote();
        await good.push(remote);
        const refs = [{ role: 'signs', target: 'y' }];
        const bad = new Log({ engine: memoryEngine(), door });
        await bad.append([{ id: 'x', concept, author: ana, stamp: 1, entity: '', refs, body }]);
        await bad.push(remote);
        const reader = await opened();
        expect(await reader.pull(remote)).toMatchObject({ taken: 1, refused: [{}] });
      }
  });

  it('refuses any tile, however hostile, without a pull that throws', async () => {
    const r = mulberry32(5);
    const nest = (n: number): string => `${'['.repeat(n)}${']'.repeat(n)}`;
    /** A column of bytes at a path, which may say that it ends elsewhere than it does. */
    const column = (path: string, end: number): CborObject =>
      [
        CBOR.String(path),
        CBOR.Bytes(Uint8Array.of(1)),
        CBOR.String('hex'),
        CBOR.Int(1),
        CBOR.Array()
          .add(CBOR.Bytes(Uint8Array.of(end, 0, 0, 0)))
          .add(CBOR.Bytes(Uint8Array.of(7))),
      ].reduce<CborArray>((out, x) => out.add(x), CBOR.Array());
    const half = '"\\ud800"';
    const odd = ['null', '1', '-0', '1e999', half, `{${half}:1}`, '{"__proto__":1}', '[]', '{}'];
    const deep = [nest(100), nest(101), nest(5000), nest(100_000)];
    const pick = (): string => gen.pick([...odd, ...odd, ...deep])(r);
    const names = ['"x"', '""', half, `"${ana}"`, '1', 'null'];
    let refused = 0;
    for (let run = 0; run < 400; run++) {
      const concept = gen.pick(['note@1', KEY_MOVE, SIGNATURE, COMMITMENT])(r);
      const stamp = gen.pick([1, -0, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60])(r);
      const name = (): string => gen.pick(names)(r);
      const refs = gen.pick([
        [0, '', ''],
        [1, '"signs"', name()],
        [2, '"moves","under"', '"x","x"'],
        [1, '1', '1'],
        [2, '"signs"', '"x"'],
      ] as const)(r);
      const signed = `{"@sealed":"","key":"${'a'.repeat(64)}","signature":${name()}}`;
      const [text, whole] = [CBOR.String, (n: number) => CBOR.Bytes(Uint8Array.of(n, 0, 0, 0))];
      const list = (...xs: readonly CborObject[]): CborObject =>
        xs.reduce<CborArray>((out, x) => out.add(x), CBOR.Array());
      const one = (x: string): CborObject => list(text(`[${x}]`), CBOR.Bytes(new Uint8Array(0)));
      const [ends, roles, targets] = refs;
      const bytes = CBOR.Array()
        .add(CBOR.String('penlog-tile/2'))
        .add(CBOR.String(concept))
        .add(CBOR.Int(1))
        .add(CBOR.Bytes(new Uint8Array(Float64Array.of(stamp).buffer)))
        .add(CBOR.String(`[${name()}]`))
        .add(one(`"${ana}"`))
        .add(one(gen.pick([name(), '""', '""'])(r)))
        .add(
          list(
            whole(ends),
            list(
              text(`[${roles}]`),
              ends < 2
                ? CBOR.Bytes(new Uint8Array(0))
                : CBOR.Bytes(Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0)),
            ),
            text(`[${targets}]`),
          ),
        )
        .add(gen.pick([list(), list(), list(column('n', 1)), list(column('n', 9))])(r))
        .add(CBOR.String(`[${gen.pick([pick(), signed])(r)}]`))
        .encode();
      const remote = memoryRemote();
      await remote.put(tileId(bytes), bytes);
      const reader = await SealedLog.open({
        content: anything,
        engine: memoryEngine(),
        vault: memoryVault(),
        door,
      });
      const pulled = await reader.pull(remote);
      expect(pulled.taken + pulled.refused.length).toBe(1);
      refused += pulled.refused.length;
    }
    expect(refused).toBe(400);
  });

  it('finds what somebody changed in the store itself, when it is asked to check everything', async () => {
    const [engine, vault] = [memoryEngine(), memoryVault()];
    const log = await opened(engine, vault);
    await log.append([draft(1), draft(2)]);
    expect(await log.verify()).toEqual({ point: await log.point(), records: 2, refused: [] });
    // One reading gets another time, and every name that depends on it is made to fit.
    const all = await engine.range('');
    const [name, bytes] = all.find(([k]) => k.startsWith('t/')) as [string, Uint8Array];
    const tile = decodeTile(bytes);
    const records = tile.ids.map((_, at) => tile.record(at));
    const changed = records[0] as Rec;
    const forged = packTile([{ ...changed, stamp: 0 }, ...records.slice(1)], { n: 'int' });
    const old = name.slice(2);
    const elsewhere = memoryEngine();
    await elsewhere.write(
      all.map(([k, v]) => [
        k.replace(old, forged.id),
        k === name
          ? forged.bytes
          : k.startsWith('n/') || k.startsWith('r/')
            ? Buffer.from(Buffer.from(v).toString().replace(old, forged.id))
            : v,
      ]),
    );
    const there = await opened(elsewhere, vault);
    expect(await there.verify()).toMatchObject({
      records: 2,
      refused: [{ id: changed.id, why: expect.stringContaining('hash') }],
    });
    expect(await there.scan({ ids: [changed.id] })).toMatchObject([
      { body: { '@invalid': expect.any(String) } },
    ]);
  });

  it('takes no text that Rust cannot hold, and no body too deep to walk', async () => {
    const log = await opened();
    const nested = (n: number): unknown => (n === 0 ? 1 : [nested(n - 1)]);
    await log.append([draft(1, { body: nested(100) })]);
    await expect(log.append([draft(1, { body: nested(101) })])).rejects.toThrow('at most 100');
    for (const body of ['\ud800', { '\udc00': 1 }, [{ a: 'x\ud83d' }]])
      await expect(log.append([draft(1, { body })])).rejects.toThrow('half a character');
    expect(await log.scan(all)).toHaveLength(1);
  });

  it('shows no content that its author sealed wrongly, and does not fail on it', async () => {
    const deep = `${'['.repeat(50_000)}${']'.repeat(50_000)}`;
    const holding = (body: string, ...lists: readonly CborObject[]): Uint8Array =>
      CBOR.Array()
        .add(lists.reduce<CborArray>((out, x) => out.add(x), CBOR.Array()))
        .add(CBOR.String('e'))
        .add(CBOR.String(body))
        .encode();
    /** A list of numbers that was taken out, or something that says it is one. */
    const taken = (path: readonly (string | number)[], kind: string, bytes: Uint8Array) =>
      CBOR.Array()
        .add(
          path.reduce<CborArray>(
            (out, x) => out.add(typeof x === 'string' ? CBOR.String(x) : CBOR.Int(x)),
            CBOR.Array(),
          ),
        )
        .add(CBOR.String(kind))
        .add(CBOR.Bytes(bytes));
    const u8 = Uint8Array.of(1);
    for (const plain of [
      ...[deep, '"\\ud800"', '{"\\udc00":1}', '1e999', '{', '{"@redacted":[]}'].map((x) =>
        holding(x),
      ),
      new TextEncoder().encode('{"entity":"e","body":1}'),
      new Uint8Array(64),
      CBOR.Array().add(CBOR.Array()).add(CBOR.Int(1)).add(CBOR.String('1')).encode(),
      holding('{"v":null}', taken(['v'], 'i16', u8)),
      holding('{"v":null}', taken(['v'], 'i8', u8)),
      holding('{"v":1}', taken(['v'], 'u8', u8)),
      holding('{"v":null}', taken(['w'], 'u8', u8)),
      holding('{"v":null}', taken(['__proto__'], 'u8', u8)),
      holding('{"0":null}', taken([0], 'u8', u8)),
      holding('[null]', taken(['0'], 'u8', u8)),
      holding('null', taken([], 'u8', u8), taken([], 'u8', u8)),
      holding('null', taken([], 'f64', new Uint8Array(Float64Array.of(Number.NaN).buffer))),
      holding('{"@moved":null}', taken(['@moved'], 'u8', u8)),
    ]) {
      const key = randomKey();
      const about = { concept: 'reading@1', author: ana, stamp: 1, entity: '', refs: [] };
      const content = seal(key, new Uint8Array(24), plain, messageOf('penlog-seal/1', about));
      const hash = sha256Bytes(key);
      const message = messageOf('penlog-record/1', about, CBOR.Bytes(content), CBOR.Bytes(hash));
      const signature = await signerNamed('ana').sign(message);
      const stored = {
        '@sealed': toBase64(content),
        key: hex(hash),
        signature: toBase64(signature),
      };
      const record = { ...about, id: signedId(message, signature), body: stored };
      const log = await opened();
      expect((await send(log, [record])).taken).toBe(1);
      await log.accept(new Map([[record.id, key]]));
      const [read] = await log.scan(all);
      expect(read).toMatchObject({
        entity: '',
        body: { '@invalid': "what was sealed is not a record's content" },
      });
    }
  });

  describe('reads content at the door', () => {
    /** Takes a whole `n`, and drops what it does not know. */
    const strict = (concept: string, { entity, body }: Content): Content | null => {
      if (concept !== 'reading@1') return null;
      const { n } = body as { n?: unknown };
      if (!Number.isInteger(n)) throw new Error('it has no n');
      return { entity: entity.toLowerCase(), body: { n } };
    };
    const strictly = (
      engine: Engine,
      content: (concept: string, c: Content) => Content | null = strict,
      vault: Vault = memoryVault(),
      copies?: Engine,
    ) =>
      SealedLog.open({
        engine,
        vault,
        content,
        signer: signerNamed('bina'),
        door,
        ...(copies && { copies }),
      });

    it('before it is sealed: what does not fit is not written, and what is not read is not kept', async () => {
      const [engine, vault] = [memoryEngine(), memoryVault()];
      const log = await strictly(engine, strict, vault);
      for (const [bad, why] of [
        [{ body: { place: 'x' } }, 'it has no n'],
        [{ body: null }, 'refused'],
        [{ concept: 'note@1' }, 'not known here'],
      ] as const)
        await expect(log.append([draft(1), draft(2, bad)])).rejects.toThrow(why);
      expect(await engine.range('')).toEqual([]);
      await log.append([draft(1, { entity: 'Sita' })]);
      expect(await log.scan(all)).toMatchObject([{ entity: 'sita', body: { n: 1 } }]);
      // Nor is the rest of it under the seal, for a reader that would take it.
      const [whole] = await (await strictly(engine, anything, vault)).scan(all);
      expect([whole?.entity, whole?.body]).toEqual(['sita', { n: 1 }]);
    });

    it('and refuses a reader that does not read its own answer the same', async () => {
      const engine = memoryEngine();
      const body = ({ n }: { n: number }): unknown => ({ n: n + 1 });
      const wrong = [
        (_: string, c: Content) => ({ ...c, body: body(c.body as { n: number }) }),
        (_: string, c: Content) => {
          if ((c.body as { done?: true }).done) throw new Error('read already');
          return { ...c, body: { done: true } };
        },
        (_: string, c: Content) => ({ ...c, body: { '@invalid': 'x' } }),
        (_: string, c: Content) => ({ ...c, body: 10n }),
      ];
      for (const content of wrong)
        await expect((await strictly(engine, content)).append([draft(1)])).rejects.toThrow(
          PenError,
        );
      expect(await engine.range('')).toEqual([]);
    });

    it('of one that was sent, when its key comes: it is named with the reason and shown to nobody', async () => {
      const [ana, remote, engine] = [await opened(), memoryRemote(), memoryEngine()];
      const good = await ana.append(Array.from({ length: 300 }, (_, i) => draft(i + 1)));
      const [bad, other] = (await ana.append([
        draft(400, { body: { secret: 7 } }),
        draft(401, { body: 'no object' }),
      ])) as [string, string];
      await ana.push(remote);
      const [vault, copies] = [memoryVault(), memoryEngine()];
      const log = await strictly(engine, strict, vault, copies);
      await log.pull(remote);
      expect((await log.scan({ ids: [bad] }))[0]?.body).toEqual({ '@sealed': true });
      await log.accept(await ana.keys([...good, bad, other]));

      const held = await log.scan({ ids: [bad, other] });
      expect(held.map((r) => [r.entity, r.body]).sort()).toEqual([
        ['', { '@invalid': 'it has no n' }],
        ['', { '@invalid': 'it has no n' }],
      ]);
      const parts = await log.parts(['reading@1']);
      const named = parts.flatMap((p) => (p.closed?.invalid ?? []).map((at) => p.tile.ids[at]));
      expect(named.sort()).toEqual([bad, other].sort());
      expect(parts.flatMap((p) => [...p.rows])).toHaveLength(300);
      expect(
        JSON.stringify(parts.map((p) => p.tile.ids.map((_, at) => p.tile.record(at)))),
      ).not.toContain('secret');
      // Another start, whose app does read them, shows them: nothing kept on the disk says otherwise.
      await log.cut('reading@1');
      await log.parts(['reading@1']);
      const later = await strictly(engine, anything, vault, copies);
      const found = (await later.scan(all)).find((r) => r.id === bad);
      expect(found?.body).toEqual({ secret: 7 });
    });
  });

  it('writes none of what was signed together when one signature is wrong', async () => {
    const real = signerNamed('ana');
    for (const wrong of [1, 2, 3]) {
      const engine = memoryEngine();
      const vault = memoryVault();
      let n = 0;
      const signer = {
        ...real,
        sign: async (m: Uint8Array) => {
          const s = Uint8Array.from(await real.sign(m));
          if (++n === wrong) s[0] = (s[0] as number) ^ 1;
          return s;
        },
      };
      const log = await SealedLog.open({ content: anything, engine, vault, signer, door });
      await expect(log.append([draft(1), draft(2), draft(3)])).rejects.toThrow('did not sign it');
      expect(await engine.range('')).toEqual([]);
    }
  });

  it('opens a pulled record once its key is handed over, and takes no other key', async () => {
    const [ana, bina, remote] = [await opened(), await opened(), memoryRemote()];
    const ids = await ana.append([draft(1), draft(2)]);
    const keys = await ana.keys(ids);
    expect(await bina.accept(keys)).toEqual({ taken: 0, refused: ids });
    await ana.push(remote);
    await bina.pull(remote);
    expect(await bodies(bina)).toEqual([{ '@sealed': true }, { '@sealed': true }]);
    const [first, second] = ids as [string, string];
    const some = new Map([
      [first, keys.get(first) as Uint8Array],
      [second, randomKey()],
    ]);
    expect(await bina.accept(some)).toEqual({ taken: 1, refused: [second] });
    expect(await bodies(bina)).toEqual([draft(1).body, { '@sealed': true }]);
  });
});

describe('a redaction', () => {
  it('leaves the MACER part of the record, says who redacted it, and forgets the rest', async () => {
    const vault = memoryVault();
    const log = await opened(memoryEngine(), vault);
    const refs = [{ role: 'supersedes', target: 'older' }];
    const [id, other] = (await log.append([draft(1, { refs }), draft(2)])) as [string, string];
    expect(await bodies(log)).toHaveLength(2); // opened, and kept at hand
    let told = 0;
    log.onLost(() => told++);
    const names = namesOf(ana, await log.keys([id, other]));
    await log.redact([id], { stamp: 9 });
    const [move] = await log.scan({ targets: [id] });
    expect(move).toMatchObject({ concept: KEY_MOVE, author: ana, stamp: 9, body: { to: null } });
    expect(await log.scan({ ids: [id] })).toEqual([
      { ...draft(1, { refs }), author: ana, id, entity: '', body: { '@redacted': [move?.id] } },
    ]);
    expect(await log.scan({ entities: ['sensor:sita'] })).toMatchObject([{ id: other }]);
    expect(await log.lostOf('reading@1')).toMatchObject({ redacted: [id] });
    expect(told).toBe(1);
    expect((await vault.get(names.slice(0, 2))).size).toBe(0);
    expect((await vault.get(names)).size).toBe(1);
    await log.redact([id], { stamp: 10 }); // a no-op
    expect(await log.scan({ targets: [id] })).toHaveLength(1);
    await expect(log.move([id], { stamp: 11, to: 'bina' })).rejects.toThrow(PenError);
  });

  it('is for the owner of the key, and the right to it moves with the key', async () => {
    const dina = signerNamed('dina').author;
    const member = (who: string, owner: string) =>
      who === owner || (owner === 'archive' && who === dina);
    const [a, b] = [
      await opened(memoryEngine(), memoryVault(), 'ana', member),
      await opened(memoryEngine(), memoryVault(), 'dina', member),
    ];
    const remote = memoryRemote();
    const [id] = (await a.append([draft(1)])) as [string];
    await a.push(remote);
    await b.pull(remote);
    await expect(b.redact([id], { stamp: 2 })).rejects.toThrow('does not own');
    await a.move([id], { stamp: 2, to: 'archive' });
    await expect(a.redact([id], { stamp: 3 })).rejects.toThrow('does not own');
    const [read] = await a.scan({ ids: [id] });
    expect(read).toMatchObject({ entity: '', body: { '@moved': [expect.any(String)] } });
    await a.push(remote);
    await b.pull(remote);
    await b.redact([id], { stamp: 4 });
    await b.push(remote);
    await a.pull(remote);
    expect(await a.lostOf('reading@1')).toMatchObject({ redacted: [id] });
  });

  it('is not the only way to lose a record: a moved key closes it to all but its new owner', async () => {
    const binas = memoryVault();
    const anas = memoryVault();
    const log = await opened(memoryEngine(), anas);
    const bina = await opened(memoryEngine(), binas, 'bina');
    const reader = await opened(memoryEngine(), memoryVault(), 'chandra');
    const remote = memoryRemote();
    const [id] = (await log.append([draft(1)])) as [string];
    const both = async () => {
      await log.push(remote);
      await bina.push(remote);
      for (const x of [log, bina, reader]) await x.pull(remote);
    };
    const reads = async (x: SealedLog) =>
      (await x.scan({ ids: [id] }))[0]?.entity === 'sensor:sita';
    await both();
    const old = await log.keys([id]);
    await reader.accept(old);
    let told = 0;
    reader.onLost(() => told++);
    expect(await reads(reader)).toBe(true);
    await log.move([id], { stamp: 2, to: signerNamed('bina').author });
    const given = await log.handover([id]);
    await both();
    expect(told).toBe(1);
    expect([await reads(log), await reads(bina), await reads(reader)]).toEqual([
      false,
      false,
      false,
    ]);
    expect((await log.keys([id])).size).toBe(0);
    // The key it had opens nothing now, and only the owner's word lets it read again.
    expect(await reader.accept(old)).toEqual({ taken: 0, refused: [id] });
    // Without the key, the new owner cannot pass it on and so lose it for all.
    await expect(bina.move([id], { stamp: 3, to: ana })).rejects.toThrow('not held here');
    expect(await bina.accept(given)).toEqual({ taken: 1, refused: [] });
    expect(await reads(bina)).toBe(true);
    await log.handed([id]);
    expect((await log.handover([id])).size).toBe(0);
    const step = [...given.keys()][0] as string;
    expect((await anas.get([id, step, `to ${step}`])).size).toBe(0);
    await reader.accept(await bina.keys([id]));
    expect([await reads(log), await reads(reader)]).toEqual([false, true]);
    expect((await log.lostOf('reading@1')).moved).toEqual([id]);
    expect((await reader.lostOf('reading@1')).moved).toEqual([]);
    // Opened again, each is as it was.
    const again = await opened(memoryEngine(), binas, 'bina');
    await again.pull(remote);
    expect(await reads(again)).toBe(true);
    await bina.redact([id], { stamp: 4 });
    await both();
    expect([await reads(bina), await reads(reader)]).toEqual([false, false]);
    expect((await binas.get([id, step, `to ${step}`])).size).toBe(0);
  });

  it('by someone who does not own the key counts for nothing, on any device', async () => {
    const log = await opened();
    const [id] = (await log.append([draft(1)])) as [string];
    // Mallory's own program signs the move that `redact` would refuse.
    const { CBOR } = await import('@cosys/cbor');
    const { messageOf, signedId } = await import('../../src/kernel/signed.ts');
    const mallory = signerNamed('mallory');
    const open = {
      concept: KEY_MOVE,
      author: mallory.author,
      stamp: 6,
      entity: '',
      refs: [
        { role: 'moves', target: id },
        { role: 'under', target: id },
      ],
    };
    const message = messageOf('penlog-move/1', open, CBOR.Array());
    const signature = await mallory.sign(message);
    const body = { to: null, signature: Buffer.from(signature).toString('base64') };
    const move = { ...open, body, id: signedId(message, signature) };
    expect(await send(log, [move])).toMatchObject({ taken: 1, refused: [] });
    expect(await log.scan({ ids: [id] })).toMatchObject([{ body: { n: 1 } }]);
  });

  it('reaches every device that pulls it, whatever came first, and a late key opens nothing', async () => {
    const r = mulberry32(3);
    for (let run = 0; run < 15; run++) {
      const bina = signerNamed('bina').author;
      const ana = await opened();
      const [desk, a, b] = [
        await opened(memoryEngine(), memoryVault(), 'bina'),
        await opened(memoryEngine(), memoryVault(), 'bina'),
        await opened(memoryEngine(), memoryVault(), 'chandra'),
      ];
      const steps = [memoryRemote(), memoryRemote(), memoryRemote()] as const;
      const ids = await ana.append(Array.from({ length: 6 }, (_, i) => draft(i)));
      await ana.push(steps[0]);
      const gone = ids.filter(() => r() < 0.5);
      const keys = await ana.keys(ids);
      await ana.move(gone, { stamp: 7, to: bina });
      const handover = await ana.handover(gone);
      expect(handover.size).toBe(gone.length);
      await ana.push(steps[1]);
      await desk.pull(steps[1]);
      await desk.redact(gone.slice(1), { stamp: 8 });
      await desk.push(steps[2]);
      for (const x of [...steps].sort(() => r() - 0.5)) {
        await a.pull(x);
        if (r() < 0.5) await a.accept(keys);
        if (r() < 0.5) await a.accept(handover);
      }
      await b.pull(steps[2]);
      await ana.pull(steps[2]);
      await a.accept(keys);
      await a.accept(handover);
      expect((await b.accept(keys)).refused).toEqual(gone);
      const kept = ids.filter((id) => !gone.includes(id));
      const readBy = async (log: SealedLog) =>
        (await log.scan(all)).filter((x) => x.entity !== '').map((x) => x.id);
      // The new owner reads what moved, and nobody else does, the old owner included.
      expect((await readBy(a)).sort()).toEqual([...kept, ...gone.slice(0, 1)].sort());
      for (const x of [ana, b]) {
        expect((await readBy(x)).sort()).toEqual([...kept].sort());
        expect(await x.lostOf('reading@1')).toEqual({
          redacted: gone.slice(1).sort(),
          moved: gone.slice(0, 1),
        });
      }
      expect(await a.lostOf('reading@1')).toEqual({ redacted: gone.slice(1).sort(), moved: [] });
      expect([...(await ana.handover(gone)).keys()]).toHaveLength(Math.min(1, gone.length));
    }
  });

  it('is worked out from what each write brought as it is from the whole log, in any order', async () => {
    type State = Record<'signed' | 'redacted' | 'moved' | 'named' | 'undecided' | 'at', unknown>;
    const stateOf = (log: SealedLog): State => {
      const { signed, redacted, moved, named, undecided, at } = log as unknown as State;
      return { signed, redacted, moved, named, undecided, at };
    };
    let undecided = 0;
    const oneRun = async (seed: number): Promise<void> => {
      const r = mulberry32(seed);
      const below = (n: number): number => Math.floor(r() * n);
      const names = ['ana', 'bina', 'dina'];
      const devices = await Promise.all(
        names.map(async (name) => {
          // One knows from the start who acts for the team, so that it acts on what the others do not count yet.
          const knows = { yes: name === 'dina' };
          const member = (who: string, owner: string) =>
            who === owner || (owner === 'team' && knows.yes);
          const [engine, vault] = [memoryEngine(), memoryVault()];
          const again = () => opened(engine, vault, name, member);
          // Without its notes it goes through everything.
          const { note: _, setNote: __, ...unnoted } = vault;
          const whole = () => opened(engine, unnoted, name, member);
          return {
            log: await again(),
            again,
            whole,
            vault,
            knows,
            author: signerNamed(name).author,
          };
        }),
      );
      type Device = (typeof devices)[number];
      const mail: ReturnType<typeof memoryRemote>[] = [];
      const ids: string[] = [];
      // A mailbox for each tile, so that a pull can bring any of them first.
      const send = async (log: SealedLog): Promise<void> => {
        const sent = memoryRemote();
        await log.push(sent);
        for (const tile of await sent.list()) {
          const one = memoryRemote();
          await one.put(tile, (await sent.get(tile)) as Uint8Array);
          mail.push(one);
        }
      };
      // The first gives a record to the team, and the third redacts it for the team, which the others cannot tell yet.
      const [first, , third] = devices as [Device, Device, Device];
      const made = new Map<string, string[]>();
      const save = async ({ log, author }: Device, stamp: number): Promise<void> => {
        const [id] = (await log.append([draft(stamp)])) as [string];
        ids.push(id);
        made.set(id, namesOf(author, await log.keys([id])));
        await send(log);
      };
      await save(first, 0);
      await first.log.move(ids, { stamp: 0, to: 'team' });
      await send(first.log);
      for (const one of mail) await third.log.pull(one);
      expect((await third.log.redact(ids, { stamp: 0 })).moved).toEqual(ids);
      await send(third.log);
      for (let stamp = 0; stamp < 40; stamp++) {
        const { log, knows } = devices[below(3)] as Device;
        const step = below(6);
        if (step === 0 && ids.length < 5) await save(devices[below(3)] as Device, stamp);
        else if (step < 4 && ids.length > 0) {
          const to = [null, 'team', devices[below(3)]?.author as string][below(3)] as string | null;
          // Refused when it is not theirs to move, which is as good a step as another.
          await log.move([ids[below(ids.length)] as string], { stamp, to }).catch(() => undefined);
        } else if (step === 4 && stamp > 30) knows.yes = true;
        else if (mail.length > 0) await log.pull(mail[below(mail.length)] as (typeof mail)[number]);
        await send(log);
        for (const d of devices) {
          await d.log.pull(memoryRemote());
          const now = stateOf(d.log);
          undecided += (now.undecided as Set<string>).size;
          const steps = [...ids, ...(now.named as Set<string>), ...mapped(now.moved)];
          const gone = [
            ...(now.redacted as Map<string, unknown>).keys(),
            ...(now.moved as Map<string, unknown>).keys(),
          ];
          expect((await d.vault.get(gone.flatMap((id) => made.get(id) ?? []))).size).toBe(0);
          const places = [...steps, ...[...made.values()].flat()];
          const keys = await d.vault.get(places);
          expect(now, `seed ${seed}, step ${stamp}`).toEqual(stateOf(await d.whole()));
          // And from what was noted last, at this write or at an earlier one.
          const noting = d.log as unknown as { note: (each: number) => Promise<void> };
          if (below(3) === 0) await noting.note(1 + below(3));
          expect(now, `seed ${seed}, step ${stamp}`).toEqual(stateOf(await d.again()));
          if (below(30) === 0) await d.log.settle();
          expect(await d.vault.get(places)).toEqual(keys);
        }
      }
    };
    const mapped = (moved: unknown) => [...(moved as Map<string, string[]>).values()].flat();
    for (let seed = 0; seed < 12; seed++) await oneRun(seed);
    expect(undecided).toBeGreaterThan(0);
  });

  it('cut short after the fact is written is finished when the log is next opened', async () => {
    const engine = memoryEngine();
    const vault = memoryVault();
    let down = true;
    const log = await opened(engine, {
      ...vault,
      destroy: async (ids) => {
        if (down) throw new Error('power cut');
        return vault.destroy(ids);
      },
    });
    const [id] = (await log.append([draft(1)])) as [string];
    const names = namesOf(ana, await log.keys([id]));
    await expect(log.redact([id], { stamp: 2 })).rejects.toThrow('power cut');
    expect(await log.scan({ ids: [id] })).toMatchObject([{ entity: '' }]);
    expect((await vault.get(names)).size).toBe(1);
    down = false;
    await opened(engine, vault);
    expect((await vault.get(names)).size).toBe(0);
  });

  it('is finished wherever the power went, though the log goes on from what it noted', async () => {
    for (const didItsWork of [false, true]) {
      for (let steps = 1, done = false; !done; steps++) {
        expect(steps).toBeLessThan(60);
        const [engine, vault] = [memoryEngine(), memoryVault()];
        let left = steps;
        const fused =
          <A extends unknown[], T>(work: (...given: A) => Promise<T>) =>
          async (...given: A): Promise<T> => {
            if (left > 1) {
              left--;
              return work(...given);
            }
            if (left === 1 && didItsWork) await work(...given);
            left = 0;
            throw new Error('power cut');
          };
        const open = () =>
          opened(
            { ...engine, write: fused(engine.write.bind(engine)) },
            {
              ...vault,
              put: fused(vault.put),
              destroy: fused(vault.destroy),
              setNote: fused(vault.setNote as NonNullable<Vault['setNote']>),
            },
          );
        const saved: string[] = [];
        const names = new Map<string, string[]>();
        const work = async (): Promise<void> => {
          const log = await open();
          saved.push(...(await log.append([draft(1), draft(2), draft(3)])));
          for (const [id, key] of await log.keys(saved))
            names.set(id, namesOf(ana, new Map([[id, key]])));
          await log.redact(saved.slice(0, 1), { stamp: 4 });
          await log.settle();
          const again = await open();
          await again.redact(saved.slice(1, 2), { stamp: 5 });
          await (await open()).settle();
        };
        done = await work().then(
          () => left > 0,
          () => false,
        );
        const log = await opened(engine, vault);
        const gone = new Set((await log.lostOf('reading@1')).redacted);
        const closed = [...gone].flatMap((id) => names.get(id) as string[]);
        expect((await vault.get(closed)).size, `${steps} steps`).toBe(0);
        const rows = await log.scan({ ids: saved });
        expect(rows.filter((r) => r.entity === 'sensor:sita')).toHaveLength(
          saved.length - gone.size,
        );
        if (done) expect([...gone].sort()).toEqual(saved.slice(0, 2).sort());
      }
    }
  });

  it('is done again in a vault that is put back as it was, and with a log that is', async () => {
    const path = join(root, 'put-back.db');
    const [engine, old] = [memoryEngine(), memoryEngine()];
    const within = async <T>(at: string, e: Engine, work: (log: SealedLog) => Promise<T>) => {
      const { vault, close } = fileVault(at);
      const done = await work(await opened(e, vault));
      close();
      return done;
    };
    const ids = await within(path, engine, async (log) => {
      const made = await log.append([draft(1), draft(2), draft(3)]);
      await log.redact(made.slice(0, 1), { stamp: 4 });
      await log.settle();
      return made;
    });
    copyFileSync(path, `${path}.old`);
    await old.write([...(await engine.range(''))]);
    const second = ids.slice(1, 2);
    const names = await within(path, engine, async (log) => {
      const found = namesOf(ana, await log.keys(second));
      await log.redact(second, { stamp: 5 });
      await log.settle();
      return found;
    });
    const held = async (at: string): Promise<number> => {
      const { vault, close } = fileVault(at);
      const { size } = await vault.get(names);
      close();
      return size;
    };
    expect([await held(path), await held(`${path}.old`)]).toEqual([0, 1]);
    await within(`${path}.old`, engine, async () => undefined);
    expect(await held(`${path}.old`)).toBe(0);
    // The old log does not know of the second redaction. What it took stays gone.
    await within(path, old, async (log) => {
      expect([...(await log.keys(ids)).keys()]).toEqual(ids.slice(2));
      await log.redact(ids.slice(2), { stamp: 6 });
    });
    // Another log, whose points are not in the note.
    await within(path, memoryEngine(), async (log) => {
      await log.append([draft(8)]);
      expect(await bodies(log)).toEqual([draft(8).body]);
    });
    await within(path, engine, async (log) => expect((await log.keys(ids)).size).toBe(0));
  });

  it('is not looked for again when the log is opened, whatever keeps its vault', async () => {
    const under = memoryVault();
    const vault = encryptedVault({ under, key: new Uint8Array(32).fill(6) });
    const engine = memoryEngine();
    const log = await opened(engine, vault);
    await log.redact(await log.append([draft(1), draft(2)]), { stamp: 3 });
    await opened(engine, vault);
    let destroyed = 0;
    const counting = { ...vault, destroy: async () => void destroyed++ };
    expect((await (await opened(engine, counting)).lostOf('reading@1')).redacted).toHaveLength(2);
    expect(destroyed).toBe(0);
    // A note that somebody changed is as good as none.
    const spoiled = { ...under, note: async () => new Uint8Array(60) };
    const other = encryptedVault({ under: spoiled, key: new Uint8Array(32).fill(6) });
    expect((await (await opened(engine, other)).lostOf('reading@1')).redacted).toHaveLength(2);
  });

  it('is finished even when the pull that brought it is cut short', async () => {
    const [author, vault, remote] = [await opened(), memoryVault(), memoryRemote()];
    const [id] = (await author.append([draft(1)])) as [string];
    await author.push(remote);
    const reader = await opened(memoryEngine(), vault, 'bina');
    await reader.pull(remote);
    await reader.accept(await author.keys([id]));
    await author.redact([id], { stamp: 2 });
    await author.push(remote);
    // The redaction arrives, and then the network goes.
    const { since: _, ...listed } = remote;
    const failing = {
      ...listed,
      list: async () => [...(await remote.list()), 'last'],
      get: async (name: string) => {
        if (name !== 'last') return remote.get(name);
        await new Promise((go) => setTimeout(go, 20));
        throw new Error('no network');
      },
    };
    await expect(reader.pull(failing)).rejects.toThrow('no network');
    expect((await vault.get([id])).size).toBe(0);
    expect(await reader.lostOf('reading@1')).toMatchObject({ redacted: [id] });
  });

  it('while tiles are being opened never leaves the old content at hand', async () => {
    const inner = memoryVault();
    let hold: (() => void) | null = null;
    const vault: Vault = {
      ...inner,
      get: async (ids) => {
        const keys = await inner.get(ids);
        if (!hold) await new Promise<void>((go) => (hold = go));
        return keys;
      },
    };
    const log = await opened(memoryEngine(), vault);
    const [id] = (await log.append([draft(1)])) as [string];
    const reading = log.scan(all);
    while (!hold) await new Promise((go) => setTimeout(go));
    await log.redact([id], { stamp: 2 });
    (hold as () => void)();
    expect(await reading).toMatchObject([{ body: { '@redacted': [expect.any(String)] } }]);
  });
});

describe('keys made ahead of their records', () => {
  it('spare most saves the wait for the vault, and none is used twice', async () => {
    const [engine, inner] = [memoryEngine(), memoryVault()];
    const given = new Map<string, Uint8Array>();
    let waits = 0;
    const vault: Vault = {
      ...inner,
      put: async (keys) => {
        waits++;
        for (const [name, key] of keys) given.set(name, key);
        await inner.put(keys);
      },
    };
    const ids: string[] = [];
    let left = 0;
    for (let at = 0; at < 3; at++) {
      const log = await opened(engine, vault);
      waits = 0;
      ids.push(...(await log.append([draft(1000 * at)])));
      // Nothing is made ahead for whoever saves once.
      expect([waits, given.size - ids.length]).toEqual([1, left]);
      for (let n = 1; n < 80; n++) {
        ids.push(...(await log.append([draft(1000 * at + n)])));
        expect(given.size).toBeLessThanOrEqual(2 * ids.length);
      }
      const many = Array.from({ length: 40 }, (_, n) => log.append([draft(1000 * at + 100 + n)]));
      ids.push(...(await Promise.all(many)).flat());
      expect(waits).toBeLessThan(12);
      // Those left behind now are never used.
      left = given.size - ids.length;
      expect(left).toBeGreaterThan(0);
    }
    const keys = await (await opened(engine, vault)).keys(ids);
    expect(new Set([...keys.values()].map(hex)).size).toBe(ids.length);
  });

  it('are out of reach of a reader who seals with one and redacts that', async () => {
    const vault = memoryVault();
    const log = await opened(memoryEngine(), vault);
    const [id] = (await log.append([draft(1)])) as [string];
    const keys = await log.keys([id]);
    expect((await vault.get(namesOf(ana, keys))).size).toBe(1);

    // Bina was given the key.
    const key = keys.get(id) as Uint8Array;
    const bina = signerNamed('bina');
    const about = { concept: 'reading@1', author: bina.author, stamp: 2, entity: '', refs: [] };
    const plain = contentBytes('e', 1);
    const content = seal(key, new Uint8Array(24), plain, messageOf('penlog-seal/1', about));
    const hash = sha256Bytes(key);
    const message = messageOf('penlog-record/1', about, CBOR.Bytes(content), CBOR.Bytes(hash));
    const signature = await bina.sign(message);
    const body = { '@sealed': toBase64(content), key: hex(hash), signature: toBase64(signature) };
    const theirs = { ...about, id: signedId(message, signature), body };
    const hers = await opened(memoryEngine(), memoryVault(), 'bina');
    await send(hers, [theirs]);
    await hers.redact([theirs.id], { stamp: 3 });
    const remote = memoryRemote();
    await hers.push(remote);

    expect((await log.pull(remote)).refused).toEqual([]);
    expect(await log.lostOf('reading@1')).toMatchObject({ redacted: [theirs.id] });
    expect(await log.scan({ ids: [id] })).toMatchObject([draft(1)]);

    // Handed on, it goes under both of its names.
    await log.move([id], { stamp: 4, to: bina.author });
    expect((await log.handover([id])).size).toBe(1);
    expect((await vault.get(namesOf(ana, keys))).size).toBe(0);
  });
});

describe('a vault in SQLite', () => {
  it('leaves no trace of a destroyed key in its files, and keeps the rest', async () => {
    const dir = mkdtempSync(join(root, 'v'));
    const files = () =>
      readdirSync(dir)
        .map((f) => readFileSync(join(dir, f)).toString('hex'))
        .join('');
    const { vault, close } = fileVault(join(dir, 'vault.db'));
    const r = mulberry32(9);
    const keys = new Map(Array.from({ length: 900 }, (_, i) => [`k${i}`, randomKey()] as const));
    await vault.put(keys);
    expect((await vault.get([...keys.keys()])).size).toBe(900);
    const before = files();
    expect([...keys.values()].every((k) => before.includes(hex(k)))).toBe(true);
    const gone = [...keys.keys()].filter(() => gen.int(0, 2)(r) === 0);
    await vault.destroy(gone);
    const after = files();
    for (const [id, key] of keys) expect(after.includes(hex(key))).toBe(!gone.includes(id));
    expect((await vault.get([...keys.keys()])).size).toBe(900 - gone.length);
    close();
  });

  it('says so when another reader still holds the old pages', async () => {
    const path = join(mkdtempSync(join(root, 'v')), 'vault.db');
    const { vault, close } = fileVault(path);
    await vault.put(new Map([['a', randomKey()]]));
    const other = new Database(path);
    other.exec('begin; select * from vault');
    await expect(vault.destroy(['a'])).rejects.toThrow('old pages');
    other.exec('commit');
    await vault.destroy([]);
    other.close();
    close();
  });
});
