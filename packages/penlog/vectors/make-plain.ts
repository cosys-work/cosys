/**
 * Writes `plain.json`: records of a kind that is written open, and what is refused that looks like one. Every
 * implementation judges them alike, and signs each draft to the same record, since the key is here and a signature is
 * not random. Run it only when the form changes:
 *
 *     npx tsx packages/penlog/vectors/make-plain.ts
 */

import { writeFileSync } from 'node:fs';

import type { Rec } from '@cosys/meta';

import { memoryEngine, memoryVault, signerOf } from '../src/index.ts';
import { Log } from '../src/kernel/log.ts';
import { KEY_MOVE, SealedLog, type Draft } from '../src/kernel/sealed.ts';
import { anything } from '../src/testing.ts';

const secret = '07'.repeat(32);
const signer = signerOf(Uint8Array.from({ length: 32 }, () => 7));
const door = (): null => null;
const bodies = [
  { price: 10, unit: 'NPR', 'é"\\\n': 'नेपाल', n: 1e21, m: -0.5, z: [null, true, { b: 1, a: 2 }] },
  {},
  null,
  [1, 'a'],
  'text',
  7,
];
const drafts: Draft[] = bodies.map((body, i) => ({
  concept: 'price@1',
  stamp: i - 1,
  entity: i === 1 ? '' : 'shop:पसल',
  refs: i === 0 ? [{ role: 'made-from', target: 'ab'.repeat(32) }] : [],
  body,
}));

async function main(): Promise<void> {
  const engine = memoryEngine();
  const log = await SealedLog.open({
    ...{ content: anything, engine, vault: memoryVault(), signer, door },
    plain: new Set(['price@1']),
  });
  const ids = await log.append(drafts);
  await log.append([{ ...(drafts[0] as Draft), concept: 'sealed@1' }]);
  const held = new Map((await new Log({ engine, door }).scan({})).map((r) => [r.id, r]));
  const good = ids.map((id, i) => ({ draft: drafts[i], record: held.get(id) as Rec }));
  const [one, two] = [good[0]?.record, good[2]?.record] as [Rec, Rec];
  const sealed = [...held.values()].find((r) => r.concept === 'sealed@1') as Rec;
  const body = one.body as Record<string, unknown>;
  const signature = body['@signed'];
  const refused: [string, Rec][] = [
    ['its entity was changed', { ...one, entity: 'shop:2' }],
    ['its stamp was changed', { ...one, stamp: 5 }],
    ['its concept was changed', { ...one, concept: 'price@2' }],
    ['its refs were taken out', { ...one, refs: [] }],
    ['a field was changed', { ...one, body: { ...body, price: 1 } }],
    ['a field was added', { ...one, body: { ...body, more: 1 } }],
    ['it has a name that says it is closed', { ...one, body: { ...body, '@redacted': [] } }],
    ['its signature is no text', { ...one, body: { ...body, '@signed': 1 } }],
    ['its signature has another name', { ...one, body: { price: 10, signature } }],
    [
      'an object is where only other bodies are',
      { ...two, body: { ...(two.body as object), '@body': {} } },
    ],
    ['a field is beside a body', { ...two, body: { ...(two.body as object), more: 1 } }],
    ['it claims to be a move', { ...one, concept: KEY_MOVE }],
    ['a sealed record shows an entity', { ...sealed, entity: 'shop:1' }],
    [
      'it is sealed and open',
      { ...sealed, body: { ...(sealed.body as object), '@signed': signature } },
    ],
  ];
  const about =
    'Records signed and not sealed, by the Ed25519 secret key here. Each draft gives its record, id and all. Those refused are not what an author signed.';
  const out = { about, secret, good, refused: refused.map(([why, record]) => ({ why, record })) };
  writeFileSync(new URL('./plain.json', import.meta.url), `${JSON.stringify(out, null, 2)}\n`);
}
void main();
