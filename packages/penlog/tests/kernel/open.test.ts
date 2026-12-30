import { generateSigningKey } from '@cosys/crypto';
import { PenError, PenLog as Meta, type Rec } from '@cosys/meta';
import { describe, expect, expectTypeOf, it } from 'vitest';

import { memoryEngine, memoryVault, PenLog, signerOf, type Log, type SealedLog } from '../../src/index.ts';

const rec = (id: string, stamp = 1): Rec => ({
  id,
  concept: 'note@1',
  author: 'ana',
  stamp,
  entity: 'page:1',
  refs: [],
  body: { says: id },
});
const { id: _, author: __, ...draft } = rec('a');
const door = () => null;
const signer = signerOf(generateSigningKey());
const content = (_concept: string, c: { entity: string; body: unknown }) => c;

describe('one PenLog', () => {
  it('is the class of @cosys/meta', () => {
    expect(PenLog).toBe(Meta);
    expect(PenLog.of([rec('a')])).toBeInstanceOf(Meta);
  });

  it('is sealed with a vault and open without one, in its type too', async () => {
    const plain = await PenLog.open({ engine: memoryEngine(), door });
    const sealed = await PenLog.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      signer,
      door,
      content,
    });
    expectTypeOf(plain).toEqualTypeOf<Log>();
    expectTypeOf(sealed).toEqualTypeOf<SealedLog>();
    expect([plain.sealed, sealed.sealed]).toEqual([false, true]);
    await plain.append([rec('a')]);
    await sealed.append([draft]);
    expect((await sealed.scan({}))[0]).toMatchObject({ entity: 'page:1', body: { says: 'a' } });
  });

  it('never opens a sealed log as a plain one unless that is asked for', async () => {
    const engine = memoryEngine();
    const vault = memoryVault();
    const sealed = await PenLog.open({ engine, vault, signer, door, content });
    await sealed.append([draft]);
    await expect(PenLog.open({ engine, door })).rejects.toThrow('give its vault');
    const relay = await PenLog.open({ engine, door, vault: null });
    expect((await relay.scan({}))[0]).toMatchObject({ entity: '' });
    expect(
      (await (await PenLog.open({ engine, vault, signer, door, content })).scan({})).length,
    ).toBe(1);
  });

  it('refuses a vault over a log that is open, and what only a vault can use', async () => {
    const engine = memoryEngine();
    await (await PenLog.open({ engine, door })).append([rec('a')]);
    await expect(
      PenLog.open({ engine, vault: memoryVault(), signer, door, content }),
    ).rejects.toThrow('not sealed');
    // @ts-expect-error a signer without a vault
    await expect(PenLog.open({ engine: memoryEngine(), door, signer })).rejects.toThrow(
      'signer need a vault',
    );
    await expect(
      // @ts-expect-error a vault without a way to read what is in it
      PenLog.open({ engine: memoryEngine(), door, vault: memoryVault() }),
    ).rejects.toThrow(PenError);
  });

  it('is found by @cosys/meta, whose folds read what it keeps', async () => {
    const engine = memoryEngine();
    const log = await Meta.open({ engine, door });
    await log.append([rec('b', 2), rec('a', 1)]);
    const again = await Meta.open({ engine, door });
    expect(
      Meta.of(await again.scan({}))
        .records()
        .map((r) => r.id),
    ).toEqual(['a', 'b']);
    const sealed = await Meta.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      door,
      ...{ signer, content },
    });
    expect(sealed.sealed).toBe(true);
  });
});
