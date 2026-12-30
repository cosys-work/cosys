import { describe, expect, it } from 'vitest';

import { memoryEngine } from '../../src/kernel/engine.ts';
import { Log, NOT_YET } from '../../src/kernel/log.ts';
import { memoryRemote, type Remote } from '../../src/kernel/remote.ts';
import { SealedLog } from '../../src/kernel/sealed.ts';
import { signerOf } from '../../src/kernel/signed.ts';
import { memoryVault } from '../../src/kernel/vault.ts';

const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const opened = (n: number): Promise<SealedLog> =>
  SealedLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signer(n),
    door: () => null,
    content: (_, content) => content,
  });
/** So large that three of them are more than one share. */
const WIDE = 'x'.repeat(400_000);
const saved = async (log: SealedLog, stamp: number, body: unknown = WIDE): Promise<string> => {
  const [id] = await log.append([{ concept: 'note@1', entity: 'e', refs: [], body, stamp }]);
  return id as string;
};

describe('a first pull', () => {
  it('shows the newest first, says how far it is, and keeps nothing else waiting', async () => {
    const [ana, bina, mail] = [await opened(1), await opened(2), memoryRemote()];
    const ids: string[] = [];
    for (let n = 0; n < 9; n++) {
      ids.push(await saved(ana, n));
      await ana.push(mail);
    }
    const old = (await mail.list())[0];
    let release = (): void => undefined;
    const slow = new Promise<void>((go) => (release = go));
    const remote: Remote = {
      ...mail,
      get: async (name) => {
        if (name === old) await slow;
        return mail.get(name);
      },
    };
    const told: number[] = [];
    let first = (): void => undefined;
    const some = new Promise<void>((go) => (first = go));
    const pull = bina.pull(remote, undefined, {
      progress: ({ done, of }) => {
        expect(of).toBe(9);
        told.push(done);
        first();
      },
    });
    await some;
    const here = new Set((await bina.scan({})).map((r) => r.id));
    expect(here.has(ids[8] as string)).toBe(true);
    expect(here.has(ids[0] as string)).toBe(false);
    // The oldest is still on its way, and neither a key nor a redaction has to wait for it.
    const newest = ids[8] as string;
    await bina.accept(await ana.keys([newest]));
    expect((await bina.scan({ ids: [newest] }))[0]?.body).toBe(WIDE);
    await bina.redact([await saved(bina, 100, 'mine')], { stamp: 101 });
    release();
    expect((await pull).taken).toBe(9);
    expect(told.length).toBeGreaterThan(1);
    expect(told).toEqual([...told].sort((a, b) => a - b));
    expect(told.at(-1)).toBe(9);
  });

  it('takes in one go what waits for something older', async () => {
    const [ana, mail] = [await opened(1), memoryRemote()];
    for (let n = 0; n < 12; n++) {
      await saved(ana, n, n % 4 === 0 ? { grants: n / 4 } : WIDE);
      await ana.push(mail);
    }
    // Each is let in by the grant before it, which has to be held by then.
    const held = new Set<number>();
    const engine = memoryEngine();
    const log = new Log({
      door: (r) => (r.stamp % 4 === 0 || held.has(Math.floor(r.stamp / 4)) ? null : NOT_YET),
      engine: {
        ...engine,
        write: async (entries) => {
          await engine.write(entries);
          for (const r of await log.scan({})) if (r.stamp % 4 === 0) held.add(r.stamp / 4);
        },
      },
    });
    const pulled = await log.pull(mail);
    expect(pulled).toMatchObject({ taken: 12, waiting: [], refused: [], place: { again: [] } });
  });

  it('asks once for what nothing can let in, and says so', async () => {
    const [ana, mail] = [await opened(1), memoryRemote()];
    for (let n = 0; n < 3; n++) {
      await saved(ana, n, 'x');
      await ana.push(mail);
    }
    let asked = 0;
    const remote = { ...mail, get: (name: string) => (asked++, mail.get(name)) };
    const log = new Log({ engine: memoryEngine(), door: () => NOT_YET });
    const told: unknown[] = [];
    const pulled = await log.pull(remote, undefined, { progress: (now) => told.push(now) });
    expect([asked, pulled.waiting.length, pulled.place.again]).toEqual([3, 3, pulled.waiting]);
    expect(told).toEqual([{ done: 3, of: 3 }]);
  });
});
