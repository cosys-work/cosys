/** What `vectors/mailbox-steps.json` does not reach: the keepers that talk to a server, a cut at a read, and a lost mailbox. */
import { describe, expect, it } from 'vitest';

import {
  couchKeeper,
  Mailbox,
  memoryEngine,
  memoryKeeper,
  memoryVault,
  PenLog,
  s3Keeper,
  signerOf,
  type Fetch,
  type Keeper,
  type Reached,
  type Synced,
} from '../../src/index.ts';

const signer = signerOf(new Uint8Array(32).fill(1));
const shared = new Uint8Array(32).fill(5);

async function device() {
  const log = await PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer,
    door: () => null,
    content: (_, x) => x,
  });
  let reached: Reached | undefined;
  return {
    log,
    save: async (n: number) =>
      (
        await log.append([
          { concept: 'note@1', entity: `thing:${n}`, stamp: n, refs: [], body: { n } },
        ])
      )[0] as string,
    sync: async (keeper: Keeper): Promise<Synced> => {
      const done = await log.sync(new Mailbox(keeper, shared), reached);
      reached = JSON.parse(JSON.stringify(done.reached)) as Reached;
      return done;
    },
    forget: () => {
      reached = undefined;
    },
    read: async () =>
      (await log.scan({ concepts: ['note@1'] }))
        .filter((r) => r.entity !== '')
        .map((r) => r.stamp)
        .sort((a, b) => a - b),
  };
}

/** Tells of each call, and may fail it. */
const watched = (to: Keeper, tell: (what: string) => void): Keeper => ({
  list: async () => (tell('list'), to.list()),
  since: async (after) => (tell('since'), (to.since as Required<Keeper>['since'])(after)),
  get: async (name) => (tell('get'), to.get(name)),
  has: async (name) => (tell('has'), (to.has as Required<Keeper>['has'])(name)),
  put: async (name, bytes) => (tell('put'), to.put(name, bytes)),
  remove: async (name) => (tell('remove'), to.remove(name)),
});

describe('a mailbox', () => {
  it('belongs to one person', async () => {
    const keeper = memoryKeeper();
    expect(await new Mailbox(keeper, shared).claim()).toBe(true);
    expect(await new Mailbox(keeper, shared).claim()).toBe(true);
    expect(await new Mailbox(keeper, new Uint8Array(32).fill(6)).claim()).toBe(false);
  });

  it('is asked for what is new and one name, and compared whole at each hundredth call', async () => {
    const keeper = memoryKeeper();
    const [desktop, phone] = [await device(), await device()];
    for (let n = 1; n <= 5; n++) await desktop.save(n);
    await desktop.sync(keeper);
    await phone.sync(keeper);
    expect(await phone.read()).toEqual([1, 2, 3, 4, 5]);
    await desktop.sync(keeper);
    const whole: number[] = [];
    for (let call = 1; call <= 200; call++) {
      const asked: string[] = [];
      await desktop.sync(watched(keeper, (what) => asked.push(what)));
      if (asked.includes('list')) whole.push(call);
      else expect(asked).toEqual(['since', 'has']);
    }
    expect(whole).toHaveLength(2);
    expect((whole[1] as number) - (whole[0] as number)).toBe(100);
  });

  it('is filled again when it was lost', async () => {
    const [desktop, phone] = [await device(), await device()];
    await desktop.save(1);
    await phone.save(2);
    const old = memoryKeeper();
    for (const x of [desktop, phone, desktop]) await x.sync(old);
    for (const forget of [true, false]) {
      const fresh = memoryKeeper();
      if (forget) desktop.forget();
      expect((await desktop.sync(fresh)).sent).toBe(2);
      const third = await device();
      await third.sync(fresh);
      expect(await third.read()).toEqual([1, 2]);
    }
  });

  it('is brought level by the next call, wherever one was cut', async () => {
    const run = async (cut: number): Promise<boolean> => {
      const keeper = memoryKeeper();
      const [desktop, phone] = [await device(), await device()];
      const id = await desktop.save(1);
      await desktop.save(2);
      await desktop.sync(keeper);
      await phone.sync(keeper);
      await phone.save(3);
      await phone.sync(keeper);
      await desktop.log.redact([id], { stamp: 9 });
      await desktop.save(4);
      let left = cut;
      const failing = watched(keeper, () => {
        if (left-- === 0) throw new Error('cut');
      });
      const ended = await desktop.sync(failing).then(
        () => true,
        (e: Error) => {
          expect(e.message).toBe('cut');
          return false;
        },
      );
      await desktop.sync(keeper);
      await phone.sync(keeper);
      for (const x of [desktop, phone]) expect(await x.read()).toEqual([2, 3, 4]);
      // The key is on no sheet any more.
      const third = await device();
      await third.sync(keeper);
      expect(await third.read()).toEqual([2, 3, 4]);
      return ended;
    };
    let cut = 0;
    while (!(await run(cut))) cut++;
    expect(cut).toBeGreaterThan(8);
  });
});

/** A bucket that lists in pages of two. */
function bucket() {
  const held = new Map<string, Uint8Array>();
  const asked: string[] = [];
  const fetch: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url.search}`);
    const key = decodeURIComponent(url.pathname.slice(1));
    if (method === 'PUT') {
      held.set(key, new Uint8Array(init?.body as Uint8Array<ArrayBuffer>));
      return new Response(null, { status: 200 });
    }
    if (method === 'DELETE') {
      held.delete(key);
      return new Response(null, { status: 204 });
    }
    if (url.searchParams.has('list-type')) {
      const keys = [...held.keys()].sort();
      const from = Number(url.searchParams.get('continuation-token')?.slice(2) ?? 0);
      const page = keys.slice(from, from + 2).map((k) => `<Key>${k}</Key>`);
      const next =
        keys.length > from + 2
          ? `<NextContinuationToken>t&amp;${from + 2}</NextContinuationToken>`
          : '';
      return new Response(`<ListBucketResult>${page.join('')}${next}</ListBucketResult>`);
    }
    const bytes = held.get(key);
    return bytes ? new Response(bytes.slice()) : new Response(null, { status: 404 });
  };
  return { fetch, asked };
}

/** A CouchDB that keeps its changes, and a revision for each document. */
function couch() {
  const docs = new Map<string, { bytes: string; rev: string }>();
  const log: { id: string; deleted?: boolean }[] = [];
  const conflicts = { left: 0 };
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  const fetch: Fetch = async (input, init) => {
    const url = new URL(String(input));
    const [, , id = '', part] = url.pathname.split('/');
    const method = init?.method ?? 'GET';
    if (id === '_all_docs') return json({ rows: [...docs.keys()].map((x) => ({ id: x })) });
    if (id === '_changes') {
      const since = Number(url.searchParams.get('since'));
      if (!(since <= log.length)) return json({}, 400);
      const results = log
        .slice(since)
        .filter((x, i, all) => !all.slice(i + 1).some((y) => y.id === x.id));
      return json({ results, last_seq: log.length });
    }
    const found = docs.get(id);
    if (method === 'PUT') {
      if (found) return json({}, 409);
      const { _attachments } = JSON.parse(String(init?.body)) as {
        _attachments: { tile: { data: string } };
      };
      docs.set(id, { bytes: _attachments.tile.data, rev: '1-a' });
      log.push({ id });
      return json({}, 201);
    }
    if (!found) return json({}, 404);
    if (method === 'DELETE') {
      if (conflicts.left-- > 0 || url.searchParams.get('rev') !== found.rev) return json({}, 409);
      docs.delete(id);
      log.push({ id, deleted: true });
      return json({});
    }
    if (part === 'tile') return new Response(Buffer.from(found.bytes, 'base64'));
    return json({ _id: id, _rev: found.rev });
  };
  return { fetch, conflicts };
}

describe('the keepers over a server', () => {
  const two = async (keeper: Keeper) => {
    const [desktop, phone] = [await device(), await device()];
    const id = await desktop.save(1);
    await desktop.save(2);
    await desktop.sync(keeper);
    await phone.save(3);
    await phone.sync(keeper);
    await desktop.sync(keeper);
    for (const x of [desktop, phone]) expect(await x.read()).toEqual([1, 2, 3]);
    await desktop.log.redact([id], { stamp: 9 });
    await desktop.sync(keeper);
    await phone.sync(keeper);
    for (const x of [desktop, phone]) expect(await x.read()).toEqual([2, 3]);
    return { desktop, phone };
  };

  it('keep a mailbox in a bucket, which is listed and not read again', async () => {
    const { fetch, asked } = bucket();
    const keeper = s3Keeper({ fetch, url: 'https://bucket.test/' });
    const { desktop } = await two(keeper);
    await desktop.sync(keeper);
    asked.length = 0;
    await desktop.sync(keeper);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((x) => x.includes('list-type=2'))).toBe(true);
  });

  it('keep one in a CouchDB, and try again when another device removed a sheet first', async () => {
    const { fetch, conflicts } = couch();
    const keeper = couchKeeper({ fetch, url: 'https://couch.test/db/' });
    await two(keeper);
    await keeper.put('x', new Uint8Array([1]));
    conflicts.left = 2;
    await keeper.remove('x');
    expect(await keeper.has?.('x')).toBe(false);
    await keeper.remove('x');
    await keeper.put('y', new Uint8Array([1]));
    conflicts.left = 3;
    await expect(keeper.remove('y')).rejects.toThrow('CouchDB remove');
    // A point of a database that was made anew.
    expect((await keeper.since?.('999'))?.whole).toBe(true);
  });
});
