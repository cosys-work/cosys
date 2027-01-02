/** Devices that each have a key of their own, and one that is lost. `crates/cosys-penlog/tests/ring.rs` does the same. */
import { readFileSync } from 'node:fs';

import { bytesToHex, hexToBytes } from '@cosys/crypto';
import { describe, expect, it } from 'vitest';

import {
  ADDS,
  devicesOf,
  EPOCH,
  Groups,
  KNOWS,
  Mailbox,
  MEMBERSHIP,
  memoryEngine,
  memoryKeeper,
  memoryVault,
  PenLog,
  REMOVES,
  signerOf,
  type Keeper,
  type Reached,
  type Synced,
} from '../../src/index.ts';
import { readHandOver, writeHandOver } from '../../src/kernel/ring.ts';

const secretOf = (n: number): Uint8Array => new Uint8Array(32).fill(n);
const keyOf = (n: number): string => signerOf(secretOf(n)).author;
const [RECOVERY, PHONE, DESKTOP, TABLET] = [1, 2, 3, 4] as const;

/** The group begins with the key that is kept offline, which writes here on one of the devices. */
const begin = { entity: 'group', stamp: 0, body: {} };

async function device(n: number, group?: string) {
  const groups = new Groups((id) => !group || id === group);
  const log = await PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer: signerOf(secretOf(n)),
    door: (r) => groups.mayWrite(r),
    content: (_, x) => x,
  });
  let reached: Reached | undefined;
  let of = group ?? '';
  let stamp = 0;
  const members = (): ReadonlySet<string> | null => devicesOf(groups, of)();
  return {
    log,
    groups,
    members,
    setGroup: (id: string) => (of = id),
    save: async (what: string) =>
      log.append([
        {
          concept: 'note@1',
          entity: what,
          stamp: ++stamp,
          refs: (groups.now(of)?.heads ?? []).map((target) => ({ role: EPOCH, target })),
          body: { what },
        },
      ]),
    sync: async (keeper: Keeper): Promise<Synced> => {
      const done = await log.sync(new Mailbox(keeper, { secret: secretOf(n), members }), reached);
      reached = JSON.parse(JSON.stringify(done.reached)) as Reached;
      expect(reached).toEqual(done.reached);
      return done;
    },
    read: async () => (await log.scan({ concepts: ['note@1'] })).map((r) => r.entity).sort(),
  };
}
type D = Awaited<ReturnType<typeof device>>;

/** A change that the recovery key signs, left where `on` syncs. */
async function change(recovery: D, on: D, group: string | null, refs: [string, number][]) {
  const knows = group ? (recovery.groups.now(group)?.heads ?? []) : [];
  const [id] = await recovery.log.append([
    {
      ...begin,
      concept: MEMBERSHIP,
      refs: [
        ...knows.map((target) => ({ role: KNOWS, target })),
        ...refs.map(([role, n]) => ({ role, target: keyOf(n) })),
      ],
    },
  ]);
  await on.log.pull(recovery.log.served());
  return id as string;
}

async function family() {
  const keeper = memoryKeeper();
  const recovery = await device(RECOVERY);
  const phone = await device(PHONE);
  const group = await change(recovery, phone, null, [
    [ADDS, PHONE],
    [ADDS, DESKTOP],
  ]);
  for (const d of [recovery, phone]) d.setGroup(group);
  const desktop = await device(DESKTOP, group);
  return { keeper, recovery, phone, desktop, group };
}
const handOvers = async (keeper: Keeper): Promise<number> =>
  (await keeper.list()).filter((name) => name.startsWith('r-')).length;

describe('a mailbox of devices with keys of their own', () => {
  it('hands its key to each device that belongs, and to no other', async () => {
    const { keeper, phone, desktop, group } = await family();
    const stranger = await device(TABLET, group);
    expect(
      await new Mailbox(keeper, { secret: secretOf(PHONE), members: phone.members }).claim(),
    ).toBe(true);
    await phone.save('one');
    expect((await phone.sync(keeper)).standing).toBe('in');
    expect((await desktop.sync(keeper)).standing).toBe('in');
    expect(await desktop.read()).toEqual(['one']);
    await desktop.save('two');
    await desktop.sync(keeper);
    await phone.sync(keeper);
    expect(await phone.read()).toEqual(['one', 'two']);
    expect(await handOvers(keeper)).toBe(1);

    const said = await stranger.sync(keeper);
    expect(said).toMatchObject({ standing: 'waits', sent: 0, keys: 0 });
    expect(said.pulled.refused).toEqual([]);
    const other = new Mailbox(keeper, { secret: secretOf(TABLET), members: stranger.members });
    expect(await other.claim()).toBe(false);
  });

  it('lets a device read all that is there once it is added', async () => {
    const { keeper, recovery, phone, desktop, group } = await family();
    const tablet = await device(TABLET, group);
    await phone.save('one');
    await phone.sync(keeper);
    await tablet.sync(keeper);
    await change(recovery, desktop, group, [[ADDS, TABLET]]);
    await desktop.sync(keeper);
    expect((await tablet.sync(keeper)).standing).toBe('in');
    expect(await tablet.read()).toEqual(['one']);
    await tablet.save('two');
    await tablet.sync(keeper);
    await phone.sync(keeper);
    expect(await phone.read()).toEqual(['one', 'two']);
    expect(await handOvers(keeper)).toBe(2);
    for (const d of [phone, desktop, tablet]) await d.sync(keeper);
    expect(await handOvers(keeper)).toBe(2);
  });

  it('shows a lost device nothing newer, and lets it leave nothing', async () => {
    const { keeper, recovery, phone, desktop, group } = await family();
    await phone.save('before');
    await phone.sync(keeper);
    await desktop.sync(keeper);
    await change(recovery, desktop, group, [[REMOVES, PHONE]]);
    await desktop.save('after');
    await desktop.sync(keeper);

    // Whoever has it still has the key of the mailbox as it was, and the password of its server.
    const said = await phone.sync(keeper);
    expect(await phone.read()).toEqual(['before']);
    // It was not told that it is out, since that is sealed too. What it leaves is under the old key.
    expect(said.pulled.refused.length).toBeGreaterThan(0);

    const tablet = await device(TABLET, group);
    await change(recovery, desktop, group, [[ADDS, TABLET]]);
    await desktop.sync(keeper);
    await tablet.sync(keeper);
    expect(await tablet.read()).toEqual(['after', 'before']);

    // Told of it, it stops by itself.
    await phone.log.pull(recovery.log.served());
    await phone.save('later').catch(() => null);
    expect(await phone.sync(keeper)).toMatchObject({ standing: 'out', sent: 0 });
  });

  it('reads what two devices sealed under two new keys at once', async () => {
    const { keeper, recovery, phone, desktop, group } = await family();
    const apart = memoryKeeper();
    await phone.save('one');
    await desktop.log.pull(recovery.log.served());
    await desktop.save('two');
    await phone.sync(keeper);
    await desktop.sync(apart);
    for (const name of await apart.list())
      await keeper.put(name, (await apart.get(name)) as Uint8Array);
    expect(await handOvers(keeper)).toBe(2);
    await phone.sync(keeper);
    expect(await phone.read()).toEqual(['one', 'two']);
    const tablet = await device(TABLET, group);
    await change(recovery, phone, group, [[ADDS, TABLET]]);
    await phone.sync(keeper);
    await tablet.sync(keeper);
    expect(await tablet.read()).toEqual(['one', 'two']);
    expect(await handOvers(keeper)).toBe(3);
  });

  it('never seals with a key from someone who does not belong', async () => {
    const { keeper, phone, desktop } = await family();
    const planted = writeHandOver(
      secretOf(9),
      [keyOf(PHONE), keyOf(DESKTOP)].sort(),
      ['00'.repeat(32)],
      new Uint8Array(64).fill(7),
    );
    const { sha256Hex } = await import('@cosys/crypto');
    await keeper.put(`r-${sha256Hex(planted)}`, planted);
    await phone.save('one');
    await phone.sync(keeper);
    await desktop.sync(keeper);
    expect(await desktop.read()).toEqual(['one']);
    const spied = new Mailbox(keeper, new Uint8Array(32));
    const thief = await device(9);
    expect((await thief.log.sync(spied)).pulled.taken).toBe(0);
  });
});

interface Written {
  readonly secret: string;
  readonly to: string[];
  readonly keys: string[];
  readonly once: string;
  readonly bytes: string;
}
it('writes the same hand-over as the crate, for those it is for', () => {
  const all = JSON.parse(
    readFileSync(new URL('../../vectors/ring.json', import.meta.url), 'utf8'),
  ) as Written[];
  for (const x of all) {
    const bytes = writeHandOver(hexToBytes(x.secret), x.to, x.keys, hexToBytes(x.once));
    expect(bytesToHex(bytes)).toBe(x.bytes);
    for (const n of [RECOVERY, PHONE, DESKTOP, TABLET]) {
      const said = readHandOver(secretOf(n), bytes);
      if (x.to.includes(keyOf(n)))
        expect(said).toEqual({
          by: signerOf(hexToBytes(x.secret)).author,
          to: x.to,
          keys: x.keys,
        });
      else expect(said).toBeNull();
      for (const at of [0, 33, 40, bytes.length - 1]) {
        const other = bytes.slice();
        other[at] = (other[at] as number) ^ 1;
        if (x.to[0] === keyOf(n) || at !== 40) expect(readHandOver(secretOf(n), other)).toBeNull();
      }
    }
  }
});
