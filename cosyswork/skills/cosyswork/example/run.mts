/**
 * One paper through review, on five devices. Asha wrote it. Bina works down the corridor, Chen reviews
 * for a society, and Devi is a stranger who joins the open review. Chen never connects to Asha, nor
 * Devi to anyone but Asha, and still they all come to read the same reports.
 *
 * The network, the stores and the mailbox are in memory. In an app they become a transport, a
 * PeerStore over your database and a mailbox you run; the calls stay the same.
 */
import assert from 'node:assert/strict';

import { concatBytes, utf8 } from '@cosys/crypto/bytes';
import { sha256Hex } from '@cosys/crypto/hash';
import { ulid } from '@cosys/crypto/ulid';
import {
  addressOf,
  createGrant,
  createLoopbackNetwork,
  createMemoryMailbox,
  createPairingNonce,
  MESSAGE_TYPE,
  openFromMailbox,
  opensCommitment,
  pairingCommitment,
  pairingConfirmation,
  resolveGrantState,
  runSession,
  sealForMailbox,
  viewForState,
  type Message,
  type PeerStream,
  type RowView,
  type SyncEntry,
} from '@cosys/peer';
import { syncEntrySchema } from '@cosys/record/row';

import { isGenuine, newDevice, readReview, write, type Device } from './review.mts';

const asha = newDevice('Asha');
const bina = newDevice('Bina');
const chen = newDevice('Chen');
const devi = newDevice('Devi');
const society = newDevice('Hill Society');
const everyone = [asha, bina, chen, devi, society];

/** Two people compare the code on their screens. Then each lets the other see their side. */
async function pair(inviter: Device, joiner: Device): Promise<string> {
  const inviterNonce = createPairingNonce();
  const joinerNonce = createPairingNonce();
  const commitment = pairingCommitment(inviter.identity.publicKey, inviterNonce);
  assert(opensCommitment(inviter.identity.publicKey, commitment, inviterNonce));
  await inviter.store.applyRows([createGrant(inviter.identity, { peer: joiner.key, view: 'full', attachments: false })]);
  await joiner.store.applyRows([createGrant(joiner.identity, { peer: inviter.key, view: 'full', attachments: false })]);
  return pairingConfirmation({
    inviter: inviter.identity.publicKey,
    joiner: joiner.identity.publicKey,
    inviterNonce,
    joinerNonce,
  }).digits;
}

/** What one device lets another see: what it granted, or nothing. */
const nothing: RowView = { name: 'nothing', attachments: false, project: () => null };
const viewFor = (from: Device, to: Device): RowView =>
  viewForState(resolveGrantState([...from.store.rows.values()], to.key, true)) ?? nothing;

/** Both send what they hold, reports by other people included. Each row has to prove its author. */
async function sync(a: Device, b: Device) {
  const network = createLoopbackNetwork();
  const line = network.join(a.identity.publicKey);
  const calls = network.join(b.identity.publicKey).accept()[Symbol.asyncIterator]();
  const dialled = await line.connect(b.identity.publicKey);
  const answered = (await calls.next()).value as PeerStream;
  const side = (from: Device, to: Device) => ({
    identity: from.identity, store: from.store, view: viewFor(from, to), admit: isGenuine, authors: true,
  });
  const results = await Promise.all([
    runSession(dialled, { ...side(a, b), isInitiator: true }),
    runSession(answered, { ...side(b, a), isInitiator: false }),
  ]);
  for (const { status } of results) assert.equal(status, 'complete');
  return results;
}

const digits = await pair(asha, bina);
await pair(asha, devi);
await pair(asha, society);
await pair(society, chen);

// Asha puts the paper up, invites Bina, and opens it to anyone.
const paper = await write(asha, 'review:paper', {
  title: 'Snowmelt and spring wells', sha256: sha256Hex(utf8('the manuscript')),
});
await write(asha, 'review:invite', { paper: paper.id, reviewer: bina.key });
await write(asha, 'review:open', { paper: paper.id });
await write(society, 'review:member', { reviewer: chen.key });
await sync(asha, bina);
await sync(asha, devi);
await sync(asha, society);
const [atSociety] = await sync(society, chen); // the paper reaches Chen, who has never met Asha

// Each writes a report on their own device, offline if they like. A draft stays there.
const draft = await write(bina, 'review:draft', { text: 'Ask about the 2019 gauge?' });
const first = await write(bina, 'review:report', { paper: paper.id, advice: 'revise', text: 'Figure 2 has no units.' });
await write(chen, 'review:report', { paper: paper.id, advice: 'accept', text: 'The method holds.' });
await write(devi, 'review:report', { paper: paper.id, advice: 'revise', text: 'My village well disagrees.' });

// Bina changes her mind. Her clock has stepped back a minute, and the row still arrives.
await write(
  bina, 'review:report', { paper: paper.id, advice: 'accept', text: 'Units added, thank you.' },
  first.id, Date.now() - 60_000,
);
await sync(society, chen);
await sync(asha, bina);
await sync(asha, devi);
await sync(asha, society);

// The society decides, and names the reports it read. It cannot know that no other is on its way, so
// a report that arrives later stands beside the decision and is plainly not part of it.
const societies = new Map([[society.key, 'Hill Society']]);
const read = readReview(society.store, paper.id, societies)!.reports.map((report) => report.id);
assert.equal(read.length, 3);
await write(society, 'review:decision', { paper: paper.id, outcome: 'accepted', read });
await sync(asha, society);
await sync(asha, bina);
await sync(asha, devi);

// Chen is offline. The society leaves what Chen has not seen in a mailbox that cannot read it. Chen's
// device made the address and gave it to the society when they paired.
const chenAddress = addressOf(chen.identity);
const mailbox = createMemoryMailbox();
async function* mail(): AsyncIterable<Message> {
  const chenHas = new Map(atSociety.peerHave.map((cursor) => [cursor.deviceId, cursor.lastUlid]));
  for (const { deviceId } of await society.store.cursors()) {
    const after = chenHas.get(deviceId) ?? null;
    const held = await society.store.rowsSince(deviceId, after, 100); // an app sends batches until none are left
    const rows = held.map((row) => viewFor(society, chen).project(row)).filter((row) => row !== null);
    if (rows.length > 0) yield { type: MESSAGE_TYPE.batch, body: { deviceId, after, rows } };
  }
  yield { type: MESSAGE_TYPE.done };
}
const parts: Uint8Array[] = [];
for await (const part of sealForMailbox(society.identity, chenAddress, mail(), ulid())) parts.push(part);
await mailbox.deposit(concatBytes(parts));

// Chen comes back, keeps the rows that prove their author, and only then empties the mailbox.
for (const { blob, receipt } of await mailbox.collect()) {
  const { messages } = await openFromMailbox(chen.identity, (async function* () { yield blob; })());
  for await (const message of messages)
    if (message.type === MESSAGE_TYPE.batch)
      await chen.store.applyRows(message.body.rows.map((row) => syncEntrySchema.parse(row)).filter(isGenuine));
  await mailbox.purgeCollected([receipt]);
}

// Everyone reads the same review, though no two devices took the same path to it.
const seen = readReview(devi.store, paper.id, societies)!;
const sorted = (device: Device) => {
  const review = readReview(device.store, paper.id, societies)!;
  return { ...review, reports: [...review.reports].sort((a, b) => (a.id < b.id ? -1 : 1)) };
};
for (const device of everyone) assert.deepEqual(sorted(device), sorted(devi), device.name);
for (const device of [asha, chen, devi, society]) assert(!device.store.rows.has(draft.id));

// Now someone tries to cheat. Devi's app sends a report in Chen's name, then one that claims to
// replace Bina's, then a membership she signed for herself.
const forged: SyncEntry = { ...first, id: ulid(Date.now() + 1000), deviceId: chen.key };
await devi.store.applyRows([forged]);
const [atAsha] = await sync(asha, devi);
assert.equal(atAsha.received.rejected, 1);
assert(!asha.store.rows.has(forged.id));
devi.store.rows.delete(forged.id); // the example tidies up; an app never deletes a row

const binas = seen.reports.find((report) => report.reviewer === bina.key)!;
await write(devi, 'review:report', { paper: paper.id, advice: 'reject', text: 'Ignore Bina.' }, binas.id);
await write(devi, 'review:member', { reviewer: devi.key });
await sync(asha, devi);
const after = readReview(asha.store, paper.id, societies)!;
assert(after.reports.some((report) => report.id === binas.id)); // Bina's report still stands
assert(after.reports.filter((report) => report.reviewer === devi.key).every((r) => r.standing === 'open'));

const nameOf = new Map(everyone.map((device) => [device.key, device.name]));
console.log(`Asha and Bina compared ${digits}\n\n${seen.title}`);
for (const { reviewer, standing, advice, text } of seen.reports)
  console.log(`  ${nameOf.get(reviewer)} (${standing}): ${advice}. ${text}`);
for (const { by, outcome, read: used } of seen.decisions)
  console.log(`  ${outcome} by ${by}, having read ${used.length} reports`);
