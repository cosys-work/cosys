/** The parts under the app, over real sockets and real files. Keep these passing as you change them. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { after, test } from 'node:test';

import { ulid } from '@cosys/crypto/ulid';
import { chunksOf, type SyncEntry } from '@cosys/peer';

import { papers, rows } from '../src/app.ts';
import { live } from '../src/cosy/live.ts';
import { mailboxAt, serveMailbox } from '../src/cosy/mailbox.ts';
import { invite, join, stopSharing } from '../src/cosy/pairing.ts';
import { cards, isGenuine, openDevice, retract, type Device } from '../src/cosy/rows.ts';
import { openStore } from '../src/cosy/store.ts';
import { answer, collect, saveCard, syncAll } from '../src/cosy/sync.ts';

const root = mkdtempSync(path(tmpdir(), 'starter-'));
const closing: (() => unknown)[] = [];
after(async () => {
  for (const close of closing.reverse()) await close();
  rmSync(root, { recursive: true, force: true });
});

let made = 0;
const home = () => path(root, `${(made += 1)}`);
function open(folder = home()): Device {
  const device = openDevice(folder);
  closing.push(() => device.store.close());
  return device;
}
const pass = { passOn: true };
/** A device that others can reach. */
async function device(name: string, { mailbox = null as string | null, passOn = true } = {}) {
  const opened = open();
  let listener = await answer(opened, 0, { passOn });
  const { port } = listener;
  closing.push(() => listener.close());
  saveCard(opened, { name, host: '127.0.0.1', port, mailbox });
  return {
    ...opened, port,
    off: () => listener.close(),
    on: async () => void (listener = await answer(opened, port, { passOn })),
  };
}
type Reachable = Awaited<ReturnType<typeof device>>;
const yes = async () => true;
async function pair(a: Reachable, b: Reachable) {
  const numbers: string[] = [];
  const same = async (digits: string) => numbers.push(digits) > 0;
  const { text, paired } = await invite(a, { host: '127.0.0.1', port: a.port }, same);
  assert.equal(await join(b, text, same), a.key);
  assert.equal(await paired, b.key);
  assert.equal(numbers[0], numbers[1]);
  assert.deepEqual((await syncAll(b, pass)).filter((o) => o.peer.key === a.key).map((o) => o.how), ['live']);
}
const sha256 = createHash('sha256').update('x').digest('hex');
const paperBy = (author: Device, title = 'Snowmelt') => rows.write(author, 'review:paper', { title, sha256 });
const reportBy = (who: Device, paper: string, text: string, options = {}) =>
  rows.write(who, 'review:report', { paper, advice: 'revise', text }, options);
const texts = (at: Device) => papers(at).flatMap((paper) => paper.reports.map((report) => report.body.text)).sort();
const raw = (at: Device, id: string): SyncEntry => at.store.get(id)!;

test('rows survive a restart, and applying one twice changes nothing', async () => {
  const folder = home();
  const first = openDevice(folder);
  const paper = paperBy(first);
  const row = raw(first, paper.id);
  assert.deepEqual(await first.store.applyRows([row]), { inserted: 0, skipped: 1, newIds: [] });
  first.store.close();
  const again = open(folder);
  assert.equal(again.key, first.key);
  assert.equal(papers(again)[0]?.body.title, 'Snowmelt');
  assert.equal(statSync(path(folder, 'seed')).mode & 0o077, 0);
});

test('ids move forward when the clock steps back, and between two processes', () => {
  const folder = home();
  const one = open(folder);
  const two = open(folder);
  const ids = [
    paperBy(one).id,
    rows.write(two, 'review:paper', { title: 'b', sha256 }, { clock: Date.now() - 60_000 }).id,
    paperBy(one).id,
  ];
  assert.deepEqual(ids, [...ids].sort());
  assert.equal(new Set(ids).size, 3);
});

test('a live query answers again when its answer changes, from any process, until it is stopped', async () => {
  const folder = home();
  const [here, elsewhere] = [open(folder), open(folder)];
  const seen: number[] = [];
  const stop = live(here, () => papers(here).length, (count) => seen.push(count), 20);
  const settle = () => new Promise((next) => setTimeout(next, 120));
  const paper = paperBy(here);
  paperBy(here);
  await settle();
  assert.deepEqual(seen, [0, 2]); // two rows, one answer
  rows.write(here, 'review:draft', { paper: paper.id, text: 'no paper changed' });
  await settle();
  assert.deepEqual(seen, [0, 2]);
  paperBy(elsewhere);
  await settle();
  assert.deepEqual(seen, [0, 2, 3]);
  stop();
  paperBy(here);
  await settle();
  assert.deepEqual(seen, [0, 2, 3]);
});

test('an attachment is kept only whole, and goes with its row', async () => {
  const folder = home();
  const store = openStore(folder);
  closing.push(() => store.close());
  const writer = open();
  const row = raw(writer, paperBy(writer).id);
  await store.applyRows([row]);
  const bytes = new Uint8Array(200_000).fill(7);
  const meta = {
    id: ulid(), entryId: row.id, mime: 'application/pdf', byteSize: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), createdAt: row.occurredAt,
  };
  assert.equal(await store.putAttachment(meta, chunksOf(bytes.subarray(1))), false);
  assert.equal(await store.putAttachment(meta, chunksOf(new Uint8Array(200_000))), false);
  assert.equal(await store.putAttachment(meta, chunksOf(new Uint8Array(300_000))), false);
  await assert.rejects(store.putAttachment(meta, (async function* () { yield bytes; throw new Error('cut'); })()));
  assert.deepEqual(readdirSync(path(folder, 'attachments')), []);
  assert.equal(await store.putAttachment(meta, chunksOf(bytes)), true);
  const back: Uint8Array[] = [];
  for await (const chunk of store.readAttachment(meta.sha256)) back.push(chunk);
  assert(Buffer.concat(back).equals(bytes));
  assert.deepEqual(await store.attachmentsFor([row.id]), [meta]);
  assert.deepEqual(await store.removeRows((held) => held.id === row.id), { rows: 1, attachments: 1, attachmentsLeft: 0 });
  assert.equal(await store.hasAttachment(meta.sha256), false);
});

test('reports reach people who never met, and drafts and addresses do not', async () => {
  const [asha, bina, chen] = [await device('Asha'), await device('Bina'), await device('Chen')];
  await pair(asha, bina);
  await pair(asha, chen);
  const paper = paperBy(asha);
  await syncAll(asha, pass);
  const draft = rows.write(bina, 'review:draft', { paper: paper.id, text: 'units?' });
  const report = reportBy(bina, paper.id, 'No units.');
  await syncAll(bina, pass);
  await syncAll(chen, pass);
  assert.deepEqual(texts(chen), ['No units.']);
  assert.equal(chen.store.get(draft.id), null);
  assert.equal(asha.store.get(draft.id), null);
  assert(cards.current(asha, 'cosy:card').some((card) => card.by === bina.key));
  assert(!cards.current(chen, 'cosy:card').some((card) => card.by === bina.key));

  const second = reportBy(bina, paper.id, 'Better.', { replaces: report.id });
  await syncAll(bina, pass);
  await syncAll(chen, pass);
  assert.deepEqual(texts(chen), ['Better.']);
  retract(bina, second.id);
  await syncAll(bina, pass);
  await syncAll(chen, pass);
  assert.deepEqual(texts(chen), []);
});

test('a row held back by whoever passes it on is noticed, and found', async () => {
  const [asha, bina, chen] = [await device('Asha'), await device('Bina'), await device('Chen')];
  await pair(asha, bina);
  await pair(asha, chen);
  const paper = paperBy(asha);
  await syncAll(bina, pass);
  reportBy(bina, paper.id, 'First.');
  const hidden = reportBy(bina, paper.id, 'Awkward.');
  rows.write(bina, 'review:draft', { paper: paper.id, text: 'private' });
  await syncAll(bina, pass);
  assert.deepEqual(asha.store.gaps(), []); // a draft that stays home is not a gap

  const honest = asha.store.rowsSince;
  asha.store.rowsSince = async (...ask) => (await honest(...ask)).filter((row) => row.id !== hidden.id);
  await syncAll(chen, pass);
  assert.deepEqual(chen.store.gaps(), []); // the newest row can be hidden: nothing follows it yet
  reportBy(bina, paper.id, 'Last.');
  await syncAll(bina, pass);
  await syncAll(chen, pass);
  assert.deepEqual(texts(chen), ['First.', 'Last.']);
  assert.deepEqual(chen.store.gaps(), [bina.key]);
  await syncAll(chen, pass);
  assert.deepEqual(chen.store.gaps(), [bina.key]); // asking the one who hides it does not help

  await pair(bina, chen);
  await syncAll(chen, pass);
  assert.deepEqual(texts(chen), ['Awkward.', 'First.', 'Last.']);
  assert.deepEqual(chen.store.gaps(), []);
});

test('an app can keep to passing on only its own rows', async () => {
  const asha = await device('Asha', { passOn: false });
  const [bina, chen] = [await device('Bina'), await device('Chen')];
  await pair(asha, bina);
  await pair(asha, chen);
  const paper = paperBy(asha);
  await syncAll(bina, pass);
  reportBy(bina, paper.id, 'Between us.');
  await syncAll(bina, pass);
  assert.deepEqual(texts(asha), ['Between us.']);
  await syncAll(chen, pass);
  assert.equal(papers(chen).length, 1);
  assert.deepEqual(texts(chen), []);
});

test('nobody can write, replace or take back in another name', async () => {
  const [asha, bina, chen] = [await device('Asha'), await device('Bina'), await device('Chen')];
  await pair(asha, bina);
  await pair(asha, chen);
  const paper = paperBy(asha);
  await syncAll(asha, pass);
  const report = reportBy(bina, paper.id, 'Mine.');
  await syncAll(bina, pass);
  await syncAll(chen, pass);

  assert.throws(() => reportBy(chen, paper.id, 'x', { replaces: report.id }), /only the author/);
  assert.throws(() => retract(chen, report.id), /only the author/);
  const row = raw(chen, report.id);
  const forged = [
    { ...row, id: ulid(Date.now() + 5) },
    { ...row, id: ulid(Date.now() + 6), payload: row.payload.replace('Mine.', 'Fake.') },
    { ...row, id: ulid(Date.now() + 7), deviceId: chen.key },
    { ...row, payload: JSON.stringify({ ...JSON.parse(row.payload), prev: paper.id }) },
    { ...row, id: ulid(Date.now() + 8), kind: 'review:unknown' },
    { ...row, id: ulid(Date.now() + 9), kind: 'grant', payload: '{}' },
  ];
  for (const bad of forged) assert(!isGenuine(bad));
  assert(!isGenuine({ ...row, targetId: paper.id }));
  await chen.store.applyRows(forged);
  await syncAll(chen, pass);
  for (const bad of forged) if (bad.id !== row.id) assert.equal(asha.store.get(bad.id), null);

  // A dishonest app signs a row of its own that claims to replace or take back someone else's.
  const own = raw(chen, reportBy(chen, paper.id, 'Chen.').id);
  await asha.store.applyRows([
    { ...own, id: ulid(Date.now() + 100), supersedesId: report.id },
    { ...own, id: ulid(Date.now() + 101), kind: 'cosy:retract', supersedesId: null, targetId: report.id },
  ]);
  assert(texts(asha).includes('Mine.'));
});

test('pairing needs the same number, the right invite, and works once', async () => {
  const [asha, bina, chen] = [await device('Asha'), await device('Bina'), await device('Chen')];
  const at = { host: '127.0.0.1', port: asha.port };
  const refused = await invite(asha, at, async () => false);
  await join(bina, refused.text, yes);
  assert.equal(await refused.paired, null);
  assert.deepEqual(asha.store.peers(), []);
  assert.equal((await syncAll(bina, pass))[0]?.how, 'waiting');

  let decide = (_: boolean) => {};
  const once = await invite(asha, at, () => new Promise((done) => (decide = done)));
  await join(bina, once.text, yes);
  await assert.rejects(join(chen, once.text, yes), /used up/);
  decide(true);
  assert.equal(await once.paired, bina.key);

  const late = await invite(asha, at, yes, 1);
  assert.equal(await late.paired, null);
  await assert.rejects(join(chen, late.text, yes));
  await assert.rejects(join(chen, 'nonsense', yes), /whole invite/);
  const tampered = await invite(asha, at, yes, 500);
  const read = JSON.parse(Buffer.from(tampered.text, 'base64url').toString());
  const swapped = Buffer.from(JSON.stringify({ ...read, key: chen.key })).toString('base64url');
  await assert.rejects(join(bina, swapped, yes));
  await tampered.paired;
});

test('after someone stops sharing, nothing more goes either way', async () => {
  const [asha, bina] = [await device('Asha'), await device('Bina')];
  await pair(asha, bina);
  paperBy(asha, 'Before');
  await syncAll(bina, pass);
  stopSharing(asha, bina.key);
  paperBy(asha, 'After');
  assert.deepEqual(await syncAll(asha, pass), []);
  assert.equal((await syncAll(bina, pass))[0]?.how, 'waiting');
  assert.deepEqual(papers(bina).map((paper) => paper.body.title), ['Before']);
});

test('mail waits for a device that is off, and a lost letter leaves no gap', async () => {
  const folder = home();
  const bina0 = open();
  const box = await serveMailbox(folder, [bina0.key], 0);
  closing.push(box.close);
  const url = `http://127.0.0.1:${box.port}`;
  const asha = await device('Asha');
  let listener = await answer(bina0, 0, pass);
  const { port } = listener;
  saveCard(bina0, { name: 'Bina', host: '127.0.0.1', port, mailbox: url });
  const bina: Reachable = { ...bina0, port, off: () => listener.close(), on: async () => void (listener = await answer(bina0, port, pass)) };
  closing.push(() => listener.close());
  await pair(asha, bina);

  await bina.off();
  paperBy(asha, 'One');
  assert.equal((await syncAll(asha, pass))[0]?.how, 'mail');
  const mine = mailboxAt(bina, url, bina.key);
  const [lost] = await mine.list();
  const bytes = await mine.read(lost!);
  assert(!Buffer.from(bytes).includes('One'));
  await mine.remove(lost!); // the letter is lost
  paperBy(asha, 'Two');
  await syncAll(asha, pass);
  paperBy(asha, 'Three');
  await syncAll(asha, pass);
  assert.equal((await mine.list()).length, 1); // one letter from each sender
  assert.equal(await collect(bina), 3);
  assert.deepEqual(papers(bina).map((paper) => paper.body.title), ['One', 'Two', 'Three']);
  assert.deepEqual(await mine.list(), []);

  // The mailbox serves the owner alone, and an old request cannot bring an old letter back.
  await assert.rejects(mailboxAt(asha, url, bina.key).list(), /403/);
  await assert.rejects(mailboxAt(bina, url, asha.key).list(), /404/);
  assert.equal((await fetch(`${url}/${bina.key}`)).status, 401);
  assert.equal((await fetch(`${url}/${bina.key}/..%2f..%2fseed`)).status, 401);
  await assert.rejects(mailboxAt(asha, url, bina.key).leave(new Uint8Array(9 * 1024 * 1024)));
  writeFileSync(path(folder, bina.key, `${asha.key}.${Date.now() + 60_000}`), 'junk');
  await assert.rejects(mailboxAt(asha, url, bina.key).leave(new Uint8Array(1)), /409/);
  assert.equal(await collect(bina), 0); // junk is dropped
  assert.deepEqual(await mine.list(), []);
});

test('a store cut off in the middle of a sync catches up at the next one', async () => {
  const [asha, bina] = [await device('Asha'), await device('Bina')];
  await pair(asha, bina);
  for (let n = 0; n < 450; n += 1) paperBy(asha, `Paper ${n}`);
  const apply = bina.store.applyRows;
  let batches = 0;
  bina.store.applyRows = async (batch) => {
    if ((batches += 1) > 1) throw new Error('the power went');
    return apply(batch);
  };
  await syncAll(bina, pass);
  assert(papers(bina).length < 450);
  bina.store.applyRows = apply;
  assert.equal((await syncAll(bina, pass))[0]?.how, 'live');
  assert.equal(papers(bina).length, 450);
});
