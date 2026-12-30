import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, it } from 'vitest';
import { z } from 'zod';

import { openFolder } from '../src/node.ts';
import { kind, memoryRemote, records, signerOf } from '../src/index.ts';

const root = mkdtempSync(join(tmpdir(), 'penlog-folder-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const Note = kind('note@1', { body: z.string(), samples: ['a', 1] });
const signer = (n: number) => signerOf(new Uint8Array(32).fill(n));
const key = new Uint8Array(32).fill(5);
const o = { key, kinds: [Note], signer: signer(1) };
const onDisk = (folder: string): Buffer =>
  Buffer.concat(readdirSync(folder).map((f) => readFileSync(join(folder, f))));

it('opens a log in a folder, encrypted, and finds it again', async () => {
  const folder = join(root, 'a', 'log');
  const log = await openFolder(folder, o);
  const notes = records(log, Note);
  const id = await notes.add({ entity: 'thing:secret', body: 'nobody may see this' });
  const kept = (await log.keys([id])).get(id) as Uint8Array;
  for (const secret of ['nobody may see', 'thing:secret', 'note@1', id, Buffer.from(kept)])
    expect(onDisk(folder).includes(secret)).toBe(false);
  log.close();
  log.close();

  const again = await openFolder(folder, o);
  expect((await records(again, Note).latest('thing:secret')).value?.body).toBe(
    'nobody may see this',
  );
  await again.redact([id], { stamp: 2 });
  again.close();
  const later = await openFolder(folder, o);
  expect((await later.explain(id)).state).toBe('redacted');
  expect((await later.verify()).refused).toEqual([]);
  later.close();

  await expect(openFolder(folder, { ...o, key: new Uint8Array(32) })).rejects.toThrow();
  await expect(openFolder(folder, { ...o, key: new Uint8Array(16) })).rejects.toThrow('32 bytes');
});

it('takes records of its own signer alone, until a door says otherwise', async () => {
  const [ana, remote] = [await openFolder(join(root, 'ana'), o), memoryRemote()];
  const id = await records(ana, Note).add({ entity: 'e', body: 'a' });
  await ana.push(remote);
  const bina = await openFolder(join(root, 'bina'), { ...o, signer: signer(2) });
  expect((await bina.pull(remote)).refused).toHaveLength(1);
  expect((await bina.explain(id)).state).toBe('refused');
  const open = await openFolder(join(root, 'open'), { ...o, signer: signer(2), door: () => null });
  expect((await open.pull(remote)).taken).toBe(1);
  for (const log of [ana, bina, open]) log.close();
});
