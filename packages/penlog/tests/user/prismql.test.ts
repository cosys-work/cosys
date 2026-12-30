import { generateSigningKey, sha256Hex } from '@cosys/crypto';
import { CONCEPTS, PresenceCodec } from '@cosys/macer';
import { grantRefs } from '@cosys/meta';
import {
  clientOf,
  contentOf,
  deletionRequest,
  defineSchema,
  Engine,
  type Access,
  type HasStore,
  tupleAccess,
} from '@cosys/prismql';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  contentOfCodecs,
  memoryEngine,
  memoryRemote,
  memoryVault,
  PenLog,
  signerOf,
} from '../../src/index.ts';

const ana = signerOf(generateSigningKey());
const bina = signerOf(generateSigningKey());
const about = { version: 1, metatype: 'organisational' } as const;
const seal = { kind: 'quorum', parties: [ana.author], need: 1 } as const;
const schema = defineSchema({
  sensor: {
    concept: { ...about, name: 'sensor', archetype: 'categorical' },
    fields: { name: { type: 'string' } },
    unique: ['name'],
    seal,
  },
  reading: {
    concept: { ...about, name: 'reading', archetype: 'numerical', roles: ['sensor'] },
    fields: {
      degrees: { type: 'number', min: -90 },
      place: { type: 'string', oneOf: ['roof', 'cellar'] },
    },
    relations: { sensor: { kind: 'one', concept: 'sensor', role: 'sensor' } },
    update: true,
    delete: 'deletionRequest',
    seal,
  },
  deletionRequest: { ...deletionRequest, seal },
});
const everything: Access = { may: () => true };
let now = 0;
const over = (store: HasStore, access = everything) =>
  new Engine({
    schema,
    store,
    access,
    hash: (text) => sha256Hex(new TextEncoder().encode(text)),
    now: () => ++now,
    authentic: () => true,
  });
const sealedLog = (signer = ana) =>
  PenLog.open({
    engine: memoryEngine(),
    vault: memoryVault(),
    signer,
    door: () => null,
    content: contentOf(schema),
  });
const roof = (degrees: number) =>
  ({ data: { entity: 'house:1', degrees, place: 'roof' } }) as const;

beforeEach(() => {
  now = 0;
});

describe('PrismQL over the log that PenLog.open gives', () => {
  for (const [name, open] of [
    ['plain', () => PenLog.open({ engine: memoryEngine(), door: () => null })],
    ['sealed', sealedLog],
  ] as const)
    it(`creates, replaces and ends records in a ${name} log`, async () => {
      const log = await open();
      const db = clientOf(over(log), ana.author);
      const first = await db.reading.create(roof(20));
      const second = await db.reading.create(roof(30));
      if (first.kind !== 'effect' || second.kind !== 'effect') throw new Error('it was refused');
      expect(first.record).toMatchObject({
        author: ana.author,
        entity: 'house:1',
        concept: 'reading@1',
      });
      const warmer = await db.reading.update({
        where: { id: first.record.id },
        data: { degrees: 21 },
      });
      if (warmer.kind !== 'effect') throw new Error('it was refused');
      expect(warmer.record.refs).toContainEqual({ role: 'supersedes', target: first.record.id });
      const asked = await db.deletionRequest.create({
        data: { entity: 'house:1', basis: 'administrative', reason: 'the wrong house' },
      });
      if (asked.kind !== 'effect') throw new Error('it was refused');
      const request = asked.record.id;
      const gone = await db.reading.delete({ where: { id: second.record.id }, request });
      expect(gone.kind).toBe('effect');
      const left = await db.reading.findMany({ asHeld: true });
      expect(left).toMatchObject({ value: [{ id: warmer.record.id, degrees: 21, place: 'roof' }] });
      expect((await log.scan({})).length).toBe(5);
    });

  it('seals what it creates, and settles over it', async () => {
    const engine = memoryEngine();
    const vault = memoryVault();
    const options = { engine, vault, signer: ana, door: () => null, content: contentOf(schema) };
    const log = await PenLog.open(options);
    const prism = over(log);
    const db = clientOf(prism, ana.author);
    const made = await db.sensor.create({ data: { entity: 'sensor:1', name: 'attic' } });
    expect(made.kind).toBe('effect');
    const relay = await PenLog.open({ engine, door: () => null, vault: null });
    expect(JSON.stringify(await relay.scan({}))).not.toContain('attic');

    const asked = await db.sensor.findUnique({ where: { name: 'attic' } });
    if (asked.kind !== 'deferral' || asked.needs === 'records' || !asked.proposal)
      throw new Error('it should wait for a choice');
    expect((await prism.commit(ana.author, asked.proposal)).kind).toBe('effect');
    // And the same after a restart.
    const again = clientOf(over(await PenLog.open(options)), ana.author);
    expect(await again.sensor.findUnique({ where: { name: 'attic' } })).toMatchObject({
      standing: 'settled',
      value: { name: 'attic' },
    });
  });

  it('reads who may do what from the log itself', async () => {
    const door = contentOf(schema);
    const log = await PenLog.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: ana,
      door: () => null,
      content: (concept, c) => (concept === 'grant@1' ? c : door(concept, c)),
    });
    const db = clientOf(over(log, tupleAccess(log, {})), ana.author);
    expect(await db.reading.create(roof(20))).toMatchObject({ code: 'not-allowed' });
    const grant = { object: 'house:1', relation: 'write', subject: { key: ana.author } };
    const [id = ''] = await log.append([
      { concept: 'grant@1', stamp: ++now, entity: 'house:1', refs: grantRefs(grant), body: grant },
    ]);
    expect((await db.reading.create(roof(20))).kind).toBe('effect');
    await log.append([
      {
        concept: 'grant@1',
        stamp: ++now,
        entity: 'house:1',
        refs: [{ role: 'retracts', target: id }],
        body: null,
      },
    ]);
    expect(await db.reading.create(roof(20))).toMatchObject({ code: 'not-allowed' });
  });

  it('has the codecs of @cosys/macer for a door', async () => {
    const log = await PenLog.open({
      engine: memoryEngine(),
      vault: memoryVault(),
      signer: ana,
      door: () => null,
      content: contentOfCodecs(CONCEPTS),
    });
    const draft = (body: unknown, concept = 'presence@1') => [
      { concept, stamp: 1, entity: 'desk:1', refs: [], body },
    ];
    const status = PresenceCodec.toJson({ status: { $: 'here' } });
    await log.append(draft(status));
    expect((await log.scan({}))[0]?.body).toEqual(status);
    await expect(log.append(draft({ status: 'asleep' }))).rejects.toThrow('refused');
    await expect(log.append(draft({}, 'toString'))).rejects.toThrow('refused');
    await expect(log.append(draft({}, 'nothing@1'))).rejects.toThrow('refused');
  });

  it('writes for the key that signs, and for no other', async () => {
    const log = await sealedLog();
    const made = await clientOf(over(log), ana.author).reading.create(roof(20));
    if (made.kind !== 'effect') throw new Error('it was refused');
    const other = clientOf(over(log), bina.author);
    const no = {
      kind: 'refusal',
      code: 'not-allowed',
      reason: 'this log is signed by another key',
    };
    expect(await other.reading.create(roof(1))).toEqual(no);
    expect(await other.reading.delete({ where: { id: made.record.id }, request: 'any' })).toEqual(
      no,
    );
    expect((await other.reading.findMany({ asHeld: true })).kind).toBe('response');
    expect((await log.scan({})).length).toBe(1);
    await expect(over(log).admit([made.record])).rejects.toThrow('by `pull`');
  });

  it('checks access and the schema before anything is sealed', async () => {
    const log = await sealedLog();
    const closed = clientOf(over(log, { may: () => false }), ana.author);
    expect(await closed.reading.create(roof(1))).toMatchObject({ code: 'not-allowed' });
    const db = clientOf(over(log), ana.author);
    expect(await db.reading.create(roof(-300))).toMatchObject({ code: 'bad-request' });
    await expect(
      log.append([
        { concept: 'reading@1', stamp: 1, entity: 'house:1', refs: [], body: { degrees: 1 } },
      ]),
    ).rejects.toThrow('place is missing');
    expect(await log.scan({})).toEqual([]);
  });

  it('shows nobody a record that it cannot open, whatever the access rule says', async () => {
    const log = await sealedLog();
    const db = clientOf(over(log), ana.author);
    const made = await db.reading.create(roof(20));
    const kept = await db.reading.create(roof(25));
    if (made.kind !== 'effect' || kept.kind !== 'effect') throw new Error('it was refused');
    const remote = memoryRemote();
    await log.push(remote);
    const phone = await sealedLog(bina);
    await phone.pull(remote);
    const there = clientOf(over(phone), bina.author);
    expect(await there.reading.findMany({ asHeld: true })).toMatchObject({ value: [] });
    await phone.accept(await log.keys([kept.record.id]));
    expect(await there.reading.findMany({ asHeld: true })).toMatchObject({
      value: [{ degrees: 25 }],
    });

    await log.redact([made.record.id], { stamp: ++now });
    expect(await db.reading.findMany({ asHeld: true })).toMatchObject({ value: [{ degrees: 25 }] });
    expect(
      await db.reading.update({ where: { id: made.record.id }, data: { degrees: 1 } }),
    ).toMatchObject({
      code: 'not-held',
    });
    // Nor will it propose to close over what it cannot read.
    const sum = await db.reading.aggregate({ _sum: { degrees: true } } as never);
    expect(sum).toMatchObject({ kind: 'deferral', proposal: null });
  });
});
