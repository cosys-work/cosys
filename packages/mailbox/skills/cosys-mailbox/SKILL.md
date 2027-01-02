---
name: cosys-mailbox
description: Run or extend @cosys/mailbox, the server that lets devices leave sealed mail for each other in CouchDB. Use when peers built on @cosys/peer must reach one that is offline, when CouchDB answers "Unknown kid" or refuses a token, when a deposit gets a 403, or when adding routes or limits to the service.
---

# @cosys/mailbox

Devices sign a challenge, get a token for one mailbox, and use it on CouchDB themselves. The service
never sees a frame. The [README](../../README.md) has the setup: a key, CouchDB's settings, and the
variables `npx @cosys/mailbox` reads.

## Who may write to whom

Each person signs a record that says so, and puts it in the directory. The service refuses one its owner
did not sign:

```ts
import { bytesToHex, randomKey } from '@cosys/crypto';
import { verifySignedRecord } from '@cosys/mailbox';
import { addressOf, identityFromSeed, listsDepositor, signDirectoryRecord } from '@cosys/peer';

const bina = identityFromSeed('bina-phone', randomKey());
const asha = identityFromSeed('asha-phone', randomKey());
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const { mailboxKey, certificate } = addressOf(bina);

const signed = signDirectoryRecord(bina, {
  mailboxKey: base64(mailboxKey),
  mailboxCertificate: base64(certificate),
  endpoint: null,
  deposits: [bytesToHex(asha.publicKey)], // Asha may write to Bina
  updatedAt: new Date().toISOString(),
});
verifySignedRecord(signed); // => true
JSON.stringify(signed).includes(bytesToHex(asha.publicKey)); // => false
listsDepositor(asha, signed.record); // => true
verifySignedRecord({ ...signed, record: { ...signed.record, deposits: [] } }); // => false
```

Anybody may read a record, so it does not say who Asha is. It holds an entry made with a secret that only Asha
and Bina can work out from their two keys, and the mailbox is named with the same secret. `pairScope` in
`@cosys/peer` makes what a token and a mailbox ask for. The service is shown the secret when a token is asked for,
so it knows who writes to whom.

## Routes of your own

`extend` runs before the service answers, with its database access, challenges and limits:

```ts
import { createMailboxService } from '@cosys/mailbox';

const service = createMailboxService({
  couchUrl: 'http://127.0.0.1:5984',
  couchAuth: 'admin:password',
  signingKeyPem: '', // your ES256 key
  extend: () => ({
    answer: async (request) =>
      request.url === '/health' ? { status: 200, body: { ok: true } } : null,
  }),
});
await service.handle({ method: 'GET', url: '/health' }, null); // => { status: 200, body: { ok: true } }
(await service.handle({ method: 'GET', url: '/nothing' }, null)).status; // => 404
```

## Rules

- CouchDB must hold the public key as `ec:<MAILBOX_KEY_ID>`, in a file. "Unknown kid" means the name is
  wrong or the line did not parse, not only that the key is missing.
- A 403 on a deposit means the recipient's record does not list the sender. The recipient's device
  publishes a new record; nobody can add a sender for them.
- A route of your own that asks whether a caller may write to somebody takes their `pass` and looks for
  `depositorEntry(caller, pass)` in the record.
- A mailbox appears when somebody first may use it. A 404 with `empty: true` means no mail yet.
- Set `MAILBOX_TRUSTED_PROXIES` behind a proxy, and only to the proxy.
- Give CouchDB's administrator password to this service and to nothing else.
- It tells nobody that mail has come. A device finds it when it next collects.

More: [README](../../README.md).
