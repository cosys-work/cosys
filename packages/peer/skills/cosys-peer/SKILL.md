---
name: cosys-peer
description: Pair devices, sync rows, grant and revoke sharing, and leave encrypted mail with @cosys/peer. Use when two devices must exchange records without a central server, when adding a transport, or when changing what another person receives.
---

# @cosys/peer

Two people pair by scanning a code. After that their devices exchange rows directly, or through a
mailbox that cannot read them. Each side sends only what a grant allows, and takes only the rows it
admits.

## Pair

```ts
import { bytesToHex, randomKey } from '@cosys/crypto';
import {
  createPairingNonce,
  decodePairingMessage,
  encodePairingMessage,
  identityFromSeed,
  pairingCommitment,
  pairingConfirmation,
} from '@cosys/peer';

const asha = identityFromSeed('asha-phone', randomKey()); // keep the seed in secure storage
const bina = identityFromSeed('bina-phone', randomKey());

// Asha shows an invite as a QR code.
const nonceA = createPairingNonce();
const invite = encodePairingMessage({
  kind: 'invite',
  peer: bytesToHex(asha.publicKey),
  name: 'Asha',
  commitment: pairingCommitment(asha.publicKey, nonceA),
});
const read = decodePairingMessage(invite);
read?.kind; // => 'invite'

// Bina replies with her key and a nonce, and Asha reveals hers. Both screens show one code.
const nonceB = createPairingNonce();
const code = pairingConfirmation({
  inviter: asha.publicKey,
  joiner: bina.publicKey,
  inviterNonce: nonceA,
  joinerNonce: nonceB,
});
/^\d+$/.test(code.digits.replace(/\s/g, '')); // => true
```

The two people compare the code before either device trusts the other.

## Sync

```ts
import { ulid } from '@cosys/crypto/ulid';
import {
  createLoopbackNetwork,
  createMemoryStore,
  FULL_VIEW,
  runSession,
  type PeerStream,
  type SyncEntry,
} from '@cosys/peer';
import { registerKinds } from '@cosys/record/kinds';

registerKinds('notes', { note: { travels: true } });
const at = new Date().toISOString();
const row: SyncEntry = {
  id: ulid(),
  kind: 'note',
  occurredAt: at,
  recordedAt: at,
  deviceId: asha.deviceId,
  source: 'manual',
  supersedesId: null,
  targetId: null,
  payload: JSON.stringify({ text: 'hello' }),
  glucoseMgdl: null,
  aiModelId: null,
  aiSuggestion: null,
};

const network = createLoopbackNetwork(); // in memory, for tests
const left = network.join(asha.publicKey);
const incoming = network.join(bina.publicKey).accept()[Symbol.asyncIterator]();
const dialled = await left.connect(bina.publicKey);
const answered = (await incoming.next()).value as PeerStream;

const shared = { view: FULL_VIEW, authors: true };
const [fromAsha, atBina] = await Promise.all([
  runSession(dialled, {
    ...shared,
    identity: asha,
    store: createMemoryStore([row]),
    isInitiator: true,
  }),
  runSession(answered, {
    ...shared,
    identity: bina,
    store: createMemoryStore(),
    isInitiator: false,
    admit: (row) => row.deviceId === asha.deviceId, // whose rows this peer may bring
  }),
]);
fromAsha.status; // => 'complete'
atBina.received.inserted; // => 1
```

A device's rows are sent in the order of their ids, from the last one the peer holds. A row whose id
is earlier than that is never sent, and the session still says `complete`. Take the time for a new id
from `nextRowTime`, which stays ahead of the last one even when the clock is set back:

```ts
import { nextRowTime } from '@cosys/record/timeline';

const clockSetBack = Date.now() - 3_600_000;
const nextId = ulid(nextRowTime({ now: clockSetBack, own: row.id, others: null }));
nextId > row.id; // => true
```

## Share, then stop

```ts
import { createGrant, createRevocation, resolveGrantState, viewForState } from '@cosys/peer';

const peer = bytesToHex(bina.publicKey);
const grant = createGrant(asha, { peer, view: 'full', attachments: false });
const given = resolveGrantState([grant], peer, true);
given.status; // => 'active'
viewForState(given)?.name; // => 'grant:full'

const stop = createRevocation(asha, {
  mode: 'stop_and_remove',
  peer,
  scope: { deviceIds: [asha.deviceId] },
});
const ended = viewForState(resolveGrantState([grant, stop], peer, true));
ended?.name; // => 'grant:revoked'
ended?.project(row) ?? null; // => null
```

## Rules

- Import from the root.
- Pass `viewForState(...)` as `view` to `runSession`. It gives `null` when nothing was ever granted, and
  a session cannot take that: do not start one, or pass `FULL_VIEW` with `authors: false` to receive
  and send nothing. Otherwise `FULL_VIEW` is for tests and a person's own devices.
- Pass `admit`. Rows are not signed one by one, so it alone says whose rows a peer may bring. Without
  it, only rows under this device's own id are refused.
- Give every new row an id from `nextRowTime`, or it may never sync.
- Never log or send an identity seed, a nonce before its reveal, or a pairing code.
- Never trust a peer until the confirmation codes match.
- Every server address is configuration. The package has none built in.
- For someone who is offline, `sealForMailbox` encrypts and `openFromMailbox` reads. The README has the
  whole mailbox example.

More: [README](../../README.md).
