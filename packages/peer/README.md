# @cosys/peer

`@cosys/peer` is the networking half of the cosys record substrate. It covers how one device proves who it is, how two people pair their devices and confirm the pairing by reading a short code to each other, and how two devices exchange sealed, append-only rows, either live over a stream or through a mailbox that holds ciphertext while one side is offline. It also covers grants that say what a peer may see, revocations that take a share back, and erasure requests that ask a holder to destroy what it holds and answer with a signed receipt. It has no transport and no vocabulary of its own: the transport, every network address and the kinds of rows that exist are supplied by the application. It was built for a patient-held health record app and a desktop app for clinics that read what patients share, and it is written so that any application with an append-only, per-device log can use it.

For a coding agent: [`skills/cosys-peer/SKILL.md`](skills/cosys-peer/SKILL.md) has short examples and the rules to keep.

## Status

This is an early release and the API may change before 1.0.

The npm package has compiled JavaScript with type declarations, so Node.js, Bun, Deno and any bundler run it as it is. The TypeScript sources are in `src/`, and React Native and Expo read those. On JSR the package is TypeScript. It is an ES module. Test files are not published; the JSON test-vector files in `src/` are.

## Install

```sh
npm install @cosys/peer
```

It is also on JSR as [`@cosys/peer`](https://jsr.io/@cosys/peer): `deno add jsr:@cosys/peer`. On Node.js or Bun, install from npm.

Dependencies:

- [`@cosys/crypto`](https://www.npmjs.com/package/@cosys/crypto): every cryptographic primitive (Ed25519, X25519, HKDF, HMAC, SHA-256, the chunked AEAD stream), plus bytes, base64 and ULID helpers.
- [`@cosys/record`](https://www.npmjs.com/package/@cosys/record): the row shape, the kind and view registries, and the schemas for grants, revocations, erasure, assertions and bridged rows.
- `zod` 4, which several modules import directly for parsing untrusted input. It also arrives through `@cosys/record`.

On React Native (Hermes), which has no Web Crypto, call `installGlobalRandom()` from `@cosys/crypto` once at start-up so that key generation and signing have an entropy source. `@cosys/crypto` uses `expo-crypto` there as an optional peer dependency.

## Import paths

Import everything from the package root. The `exports` map has one entry, `.`, pointing at `src/index.ts`, which re-exports the whole public API:

```ts
import { identityFromSeed, runSession, createCouchMailbox } from '@cosys/peer';
```

Rows only parse once their kind is registered. The substrate's own kinds (`tombstone`, `grant`, `revoke`, `erasure_request`, `erasure_receipt`, `assert`) are registered by `@cosys/record`. An application registers its own kinds and views with `registerKinds` from `@cosys/record/kinds` and `registerViews` from `@cosys/record/views` before it syncs.

## What's inside

### Identity and the handshake

- `identityFromSeed(deviceId, seed)` builds a `DeviceIdentity` (an Ed25519 key pair from a 32-byte seed, plus a per-install device id). The identity signs; it never encrypts.
- `deriveTransportSeed(identity, label)` derives a separate transport key from the identity, so a transport key never becomes a second root secret. `certifyTransportKey` and `verifyTransportCertificate` sign and check a statement that a transport key belongs to an identity.
- `signHello`, `verifyHello` and `deriveSessionKeys` are the session handshake: each side signs a fresh ephemeral X25519 key, and HKDF over the exchange and the handshake transcript gives one key per direction (`SessionKeys`, `HandshakeHalf`).

### Pairing and the confirmation code

- Two people pair in three messages: an invite carrying the inviter's key and a commitment to a random nonce, a reply carrying the joiner's key and nonce and the commitment it answers, and a reveal of the inviter's nonce. `createPairingNonce`, `pairingCommitment`, `opensCommitment` and `pairingConfirmation` implement this, and `encodePairingMessage` / `decodePairingMessage` turn each `PairingMessage` into one line of text that survives being pasted into a chat app, with a checksum so a truncated paste fails.
- `pairingConfirmation` derives a `ConfirmationCode` from both keys and both nonces: four picture ids from a list of 64 (`CONFIRMATION_EMOJI`, `CONFIRMATION_EMOJI_COUNT`) and six digits (`CONFIRMATION_DIGITS`). The display name is never an input.
- `confirmationCode(a, b)` derives a code from two keys alone, for routes where one key arrives inside an operator-signed listing rather than through a chat.
- `encodePairingInvite` / `decodePairingInvite` read and write the simpler key-and-name form. `PAIRING_URI_PREFIX`, `PAIRING_NONCE_BYTES` and `MAX_PAIRING_NAME_BYTES` are the format's constants.

### Glyphs

- `CONFIRMATION_GLYPH` maps each of the 64 picture ids to a system emoji, and `glyphFor(id)` returns one. The protocol carries ids, so the drawing can change without changing the code a pair of keys produces. The six digits carry the security; the pictures help two people compare a code aloud.

### The transport seam

- `PeerTransport` and `PeerStream` are the interface a transport implements: dial a peer by public key and get an ordered, half-closable duplex of bytes. `ConnectionPath` reports `direct`, `relay`, `local` or `unknown`. `PeerStreamError` marks a stream that ended mid-read.
- `createIrohTransport(options)` implements the seam over an iroh binding that you inject (`IrohBinding`, `IrohEndpoint`, `IrohConnection`, `IrohBiStream`). The package imports no native module. You also supply `relayUrl`, `resolve(identityKey)` and `identify(endpointId)`; `identify` returning null refuses a stranger before any handshake. `irohEndpointId(identity)` computes the endpoint id without binding, and `IROH_TRANSPORT_LABEL` is the derivation label.
- `createLoopbackNetwork(faults)` is an in-process transport with fault injection (`cutAfterBytes`, offline keys) for tests (`LoopbackNetwork`, `LoopbackFaults`).

### The wire and the session

- `messages` defines five message types (`MESSAGE_TYPE`: cursors, batch, attachment, chunk, done) and the `Message`, `Cursor`, `AttachmentBody` and `SyncEntry` types. `syncEntrySchema` parses one row; `VIEW_NAME_MAX_LENGTH` bounds the view name a batch declares. `ProtocolError` is thrown for malformed or unauthenticated input.
- `wire` frames a session: `SESSION_MAGIC`, `encodeHandshake`, `readHandshake`, then `sealMessages` / `openMessages`, which seal each message as its own chunk of the `@cosys/crypto` stream format. `MAX_BATCH_BYTES` and `wireRowBytes` bound a batch.
- `runSession(stream, options)` runs one sync over a dialled stream: handshake, exchange cursors, send each device log's rows since the peer's cursor through `options.view`, apply what arrives and `options.admit` allows, and honour any revocations that arrive (on a device that `authors`, only those addressed to it, unless you pass `honourRevocations`). It returns a `SyncResult` with counts, cursors, timings and `status: 'complete' | 'interrupted'`. A dropped connection is `interrupted`, not an exception; a failed handshake throws.
- `PeerStore` is the seam onto your database: cursors, rows since a ULID, insert-if-new, attachments, and the one destructive call (`removeRows`) used by revocation and erasure. `createMemoryStore` is an in-memory implementation for tests. `RowApplyResult` reports inserted and skipped rows.

### Mailbox and deposits

- `mailboxKey(identity)` derives a static X25519 mailbox key, certified by the identity, and `addressOf(identity)` returns the `MailboxAddress` a sender needs. `sealForMailbox` seals messages for an offline recipient into the same container a live session uses; `openFromMailbox` opens it and returns the sender's identity key (`MailboxDelivery`). Mailbox blobs do not have forward secrecy; live sessions do.
- `Mailbox` is the queue interface (`deposit`, `collect`, `purgeCollected`, `waitForMail`), with `MailboxItem` and `MailboxReceipt`. Frames are purged only after the caller has applied them. `createMemoryMailbox` is a test implementation.
- `depositAllowlist(rows, paired, options)` computes which peers may deposit into an account's mailboxes from that account's own log, keeping a peer whose share ended only while an erasure receipt from it is still owed (`DEPOSIT_ANSWER_WINDOW_DAYS`).

### CouchDB mailbox (`couch/`)

- `CouchClient` reaches CouchDB with `fetch` only (`_bulk_docs`, `_changes`, `_purge`, attachments, a local checkpoint). It takes a `TokenSource` callback and an optional injected `fetch` (`CouchClientOptions`) and throws `CouchError` with the HTTP status. Every response is parsed as untrusted.
- `createCouchMailbox(options)` implements `Mailbox` over one CouchDB database per relationship (`CouchMailboxOptions`, `MailboxScope` of `peer` or `group`). `pairScope(own, { recipient, depositor })` makes the scope of the mailbox two people share, with a secret that only they can work out from their two keys. For the few keys that sign but can share no secret, it is a mailbox that stays empty, so one such key does not stop a run over several people. `mailboxDatabaseName(recipientKey, scope)` names the database with it, so that nobody else can ask whether it exists; `MAX_DEPOSIT_BYTES` bounds one deposit.
- `createProvisioningClient({ server })` is the client of a provisioning service: it signs a server nonce with the device key and receives a short-lived token scoped to one database and one role (`MailboxTarget`, `MailboxRole` of `deposit` or `collect`). Its methods are `token`, `tokenSource`, `depositWithCode` (one frame into a bridge's intake by a pairing code, `IntakeTarget`), `purge`, `registerPushToken` and `poke`, plus the telemetry-mailbox calls below. `poke` asks the service to wake a recipient's phone and sends only signed identifiers, no content. `ProvisioningError` carries the status and body; `SigningKey`, `ErasureAnswer` and `ProvisioningClient` are its types.
- `createPilotClient`, `sealPilotFrame` and `openPilotFrame` handle a deposit-only mailbox for opt-in telemetry, named per telemetry key (`PILOT_MAILBOX_PREFIX`, `pilotMailboxName`), with consent, revoke, one idempotent deposit per document id, and erasure by capability (`PilotClient`, `PilotClientOptions`, `PilotDepositResult`).

### Directory

- `signDirectoryRecord` and `verifyDirectoryRecord` sign and check a `DirectoryRecord`: where an identity's mailbox is, its certified mailbox key, its endpoint id, who may deposit, any groups, and an optional bridge intake (`DirectoryIntake`). You give `deposits` as identity keys, and the record holds an entry for each that only that depositor and the record's owner can recognise, since anybody may read a record. `listsDepositor(own, record)` says whether it lists you. A record must be signed by the identity it describes and its mailbox name must match that key.
- `createDirectoryClient({ server })` returns `lookup(identityKey)`, which refuses any record it cannot verify or that is older than `maxAgeMs` (default seven days), and `publish(identity, record)` (`DirectoryClientOptions`). The directory is trusted for availability, never for keys.

### Grants, levels and revocation

- `createGrant(identity, payload)` writes a share as a row on the granting device's own log (`GrantPayload`: peer, view, optional kinds, period, `alsoViews` and `emergency`, and whether attachments travel). `grantPayloadSchema` is the shape, re-exported from `@cosys/record`.
- `resolveGrantState(rows, peerKey, authors)` folds the log into a `GrantState` of `active`, `revoked` or `none`; `resolveGrant` returns the active payload or null. `viewForState(state, context)` and `grantView(grant, context)` return the `RowView` to sync that peer under. A revoked grant's view sends exactly one row, the revocation, so the peer is told the share ended.
- Views are registered by the application with `@cosys/record/views`. This package exports the substrate's `FULL_VIEW`, `projectsItself`, `scopeKindsOf` and the `RowView` (alias `PeerView`) and `ViewContext` types. A view is applied before sealing, per peer.
- `createRevocation(identity, payload)` writes a revocation with a mode from `REVOCATION_MODES`: `stop_sending` or `stop_and_remove`. `applyRevocation(store, row)` and `honourRevocations(store, rows)` carry it out on the receiving side and return a `RevocationReport`, which always names what software cannot reach (exports, copies, anything written down). `revocationPayloadSchema`, `RevocationPayload`, `RevocationScope` and `RevocationMode` are the shapes.

### Erasure

- `createErasureRequest(identity, { peer, scope })` writes a signed request addressed to one holder. `readErasureRequest` verifies one and `erasureRequestDigest` hashes it.
- `honourErasure(store, request, identity, details)` removes the rows in scope, never the holder's own rows, and returns a signed `erasure_receipt` row that states what was removed, what remains, the outcome (`complete` or `partial`) and, for an archive, its backup window (`HolderDetails`, `ErasureHolder`). A receipt is a signed statement by the holder, not proof that bytes were destroyed.
- `readErasureReceipt`, `receiptRequestId`, `pendingErasures` and `resolveErasures` check receipts against their requests and track each request as `waiting`, `answered` or `overdue` after `ERASURE_ANSWER_DAYS` (`ErasureState`, `ErasureStatus`, `ErasureRequestPayload`, `ErasureReceiptPayload`).
- `erasureRoute(peer, inner, requests)` wraps a view so the request reaches its holder and rows it was asked to erase are never sent to it again. `receiptRoute(requester, holderDeviceId)` sends a holder's receipts back to the requester and nothing else.
- `holder` checks a server-side holder's signed erasure receipt against keys the build pins: `verifyHolderReceipt`, `signedHolderReceiptSchema`, `erasureCapability`, `capabilityCommitment` and `requestDigest` (`HolderPins`, `HolderReceipt`, `SignedHolderReceipt`, `ReceiptCheck`).

### Clinic

- `clinicGrant(clinicKey, share)` builds the grant for a clinic share, always the `full` view, with the patient choosing kinds, period and attachments (`ClinicShare`). `CLINIC_CONSENT_VERSION` names the consent text version both sides record.
- `clinicEntryBytes` and `clinicEntryProblem(signed, trustedSigners, now)` check an operator-signed `ClinicDirectoryEntry` (`SignedClinicEntry`) offline, against a list of trusted signer keys and the clock, and return a `ClinicEntryProblem` or null. `CLINIC_ENTRY_MAX_DAYS` caps an entry's validity.
- `encodeClinicInvite` / `decodeClinicInvite` carry a signed entry as one line of text (`ClinicInvite`, `CLINIC_INVITE_PREFIX`).

### Bridge directory and bridged rows

A bridge is a server-side actor that converts a foreign export into signed rows for one patient (see `@cosys/bridge`).

- `bridgeEntryBytes`, `bridgeEntryProblem` and `pairedBridges` check operator-signed `BridgeDirectoryEntry` records (`SignedBridgeEntry`, `BridgeEntryProblem`, `BRIDGE_ENTRY_MAX_DAYS`) and produce the map of paired bridge keys to the kinds each may write.
- `encodeBridgeInvite` / `decodeBridgeInvite` carry an entry, a subject and a one-time code (`BridgeInvite`, `BRIDGE_INVITE_PREFIX`). `PAIRING_CODE` is the code's pattern, `pairingCodeDigest` binds a code to one bridge key, and `bridgePairingAssertion` builds the patient's `paired_with` claim. `bridgeOfAssertion` reads an entry as an assertion.
- `signBridgeRow(header, patient, input, signer)` signs a bridged row with both the bridge key and a per-instance key derived by `bridgeInstanceSeed` (`BridgeSigner`, `BridgeRowHeader`). `verifyBridgeRow(row, paired, patient)` checks it on the receiving device and returns the payload or a `BridgeRowRefusal`. `readBridgeReceipt` checks a bridge's answer to an erasure request.

### Assertions

- `signAssertion(header, assertion, seed)` signs a claim as an `assert` row. `verifyAssertion(row, context)` checks the signature and validity window, and limits what a paired clinic's key may claim (`AssertionContext`, `AssertionRefusal`). `licensedClinicAssertion` reads a signed clinic entry as an assertion.
- `agentAssertion` builds a pseudonym's grant to a program (`agent_for`), and `revokingAssertion` takes an assertion back.
- `mayAct(act, context)` says whether a key may do an act, from the assertions the receiver holds as of a cut. A person needs a vetting from a directory key the receiver believes, and the role the act asks for. A program needs a grant that covers the act's area, from a pseudonym that meets both. A reserved act is always refused to a program. It answers `{ as: 'person' }`, `{ as: 'agent', for, grant }` or `{ refused }`.

### Relay access

- `relayAccessToken`, `parseRelayAccessKey` and `withRelayAccess` derive and attach an HMAC token from a release key and an endpoint id (`RelayAccessKey`, `RELAY_ACCESS_VERSION`, `RELAY_TOKEN_PARAM`).
- `createRelayTokenSource` chooses which token an endpoint presents, per a mode (`RelayAccessMode`, `RELAY_ACCESS_MODES`, `DEFAULT_RELAY_ACCESS_MODE`, `parseRelayAccessMode`): the derived token, a relay pass obtained with a platform integrity check (`IntegrityProvider`), or both. `createRelayAccessClient` talks to the relay's access routes, `createRelayPassCache` and `parseRelayPass` handle held passes (name the relay in `relayName`, and call `forget(endpointId)` when a relay refuses one), and the `RELAY_PASS_*` constants set renewal, back-off and step timeouts. Errors are `RelayAccessError`, `RelayPassTimeoutError` and `RelayPassUnavailableError`.

## Usage

### Pair two people

```ts
import {
  createPairingNonce,
  decodePairingMessage,
  encodePairingMessage,
  glyphFor,
  identityFromSeed,
  pairingCommitment,
  pairingConfirmation,
} from '@cosys/peer';
import { bytesToHex } from '@cosys/crypto';

// The seed comes from your secure storage; it is never logged or sent.
const me = identityFromSeed('device-a', seed);
const myNonce = createPairingNonce();
const myCommitment = pairingCommitment(me.publicKey, myNonce);

// 1. Send the invite.
const invite = encodePairingMessage({
  kind: 'invite',
  peer: bytesToHex(me.publicKey),
  name: 'Asha',
  commitment: myCommitment,
});

// 2. When the reply arrives, check it answers this invite, then send the reveal and show the code.
// A reply names the commitment it answers; one for any other invite is stale, and one from an
// older app (`old_reply`) is refused with a word to update it.
const reply = decodePairingMessage(replyText);
if (reply?.kind === 'reply' && reply.commitment === myCommitment) {
  const reveal = encodePairingMessage({ kind: 'reveal', nonce: myNonce });
  const code = pairingConfirmation({
    inviter: me.publicKey,
    joiner: reply.peer,
    inviterNonce: myNonce,
    joinerNonce: reply.nonce,
  });
  show(code.emoji.map(glyphFor), code.digits);
}
```

The joiner checks the reveal with `opensCommitment(invite.peer, invite.commitment, reveal.nonce)` before computing the same code.

### Sync two devices over the loopback

```ts
import { ulid } from '@cosys/crypto/ulid';
import { registerKinds } from '@cosys/record/kinds';
import {
  admitDevices,
  createLoopbackNetwork,
  createMemoryStore,
  FULL_VIEW,
  identityFromSeed,
  runSession,
  type PeerStream,
  type SyncEntry,
} from '@cosys/peer';

registerKinds('notes', { note: { travels: true } });

const a = identityFromSeed('device-a', seedA);
const b = identityFromSeed('device-b', seedB);
const at = new Date().toISOString();
const row: SyncEntry = {
  id: ulid(),
  kind: 'note',
  occurredAt: at,
  recordedAt: at,
  deviceId: a.deviceId,
  source: 'manual',
  supersedesId: null,
  targetId: null,
  payload: JSON.stringify({ text: 'hello' }),
};

const network = createLoopbackNetwork();
const left = network.join(a.publicKey);
const right = network.join(b.publicKey);
const incoming = right.accept()[Symbol.asyncIterator]();
const dialled = await left.connect(b.publicKey);
const answered = (await incoming.next()).value as PeerStream;

const [fromA, atB] = await Promise.all([
  runSession(dialled, {
    identity: a,
    store: createMemoryStore([row]),
    view: FULL_VIEW,
    authors: true,
    isInitiator: true,
    admit: admitDevices([b.deviceId]),
  }),
  runSession(answered, {
    identity: b,
    store: createMemoryStore(),
    view: FULL_VIEW,
    authors: true,
    isInitiator: false,
    admit: admitDevices([a.deviceId]), // whose rows this peer may bring
  }),
]);
// fromA.status === 'complete', atB.received.inserted === 1
```

`admit` is required. Rows are not signed one by one, so it alone says whose rows a peer may bring: `admitDevices(ids)` takes rows from those devices, and `admitAny` takes every row, for tests and a person's own devices.

Take the time in each new row's id from `nextRowTime` (`@cosys/record/timeline`). A row whose id is earlier than one the peer already holds from this device is not sent. The peer's `SyncResult.behind` then names the log and how many rows are missing, and passing those device ids as `askWhole` to its next session brings them. Rows the peer refused or erased count as missing too. To know the number, the sender reads each log up to the peer's cursor; `countHeld: false` turns that off.

In an app, replace the loopback with `createIrohTransport` and the memory store with a `PeerStore` over your database.

### Share, then stop sharing

```ts
import { createGrant, createRevocation, resolveGrantState, viewForState } from '@cosys/peer';
import { bytesToHex } from '@cosys/crypto';

// `store` is your PeerStore; `allRows` is the granting account's own log.
const peer = bytesToHex(b.publicKey);
await store.applyRows([createGrant(a, { peer, view: 'full', attachments: false })]);

const state = resolveGrantState(allRows, peer, true); // { status: 'active', grant }
const view = viewForState(state); // pass as `view` to runSession; null when nothing was granted, which sends nothing

await store.applyRows([
  createRevocation(a, { mode: 'stop_and_remove', peer, scope: { deviceIds: [a.deviceId] } }),
]);
```

### Leave mail for a peer who is offline

```ts
import { hexToBytes } from '@cosys/crypto';
import { concatBytes } from '@cosys/crypto/bytes';
import { fromBase64 } from '@cosys/crypto/base64';
import { ulid } from '@cosys/crypto/ulid';
import {
  createCouchMailbox,
  createDirectoryClient,
  createProvisioningClient,
  pairScope,
  sealForMailbox,
} from '@cosys/peer';

// Every address is your configuration; the package has none built in.
const directory = createDirectoryClient({ server: config.directory });
const provisioning = createProvisioningClient({ server: config.service });

const record = await directory.lookup(peerKey);
const to = {
  identityKey: hexToBytes(record.identity),
  mailboxKey: fromBase64(record.mailboxKey),
  certificate: fromBase64(record.mailboxCertificate),
};
const scope = pairScope(me, { recipient: peerKey, depositor: me.publicKey });
const mailbox = createCouchMailbox({
  server: config.mailbox,
  recipientKey: peerKey,
  scope,
  fromKey: me.publicKey,
  token: provisioning.tokenSource(me, { role: 'deposit', recipient: peerKey, scope }),
});

// `messages` is an AsyncIterable<Message>, for example one batch followed by `done`.
const parts: Uint8Array[] = [];
for await (const part of sealForMailbox(me, to, messages, ulid())) parts.push(part);
await mailbox.deposit(concatBytes(parts));
await provisioning.poke(me, peerKey); // optional wake-up; carries no content
```

## Design rules and guarantees

- The package names no network host. Every address (`server`, `database`, `service`, `mailbox`, `relayUrl`) is a parameter with no default, and every HTTP client accepts an injected `fetch`. The source repository checks this mechanically.
- The application supplies the transport. A session runs over any `PeerTransport`; iroh arrives as an injected binding, the mailbox is CouchDB over `fetch`, and the push wake-up is a request to your own service. The package imports no native module, push SDK or CouchDB library.
- Every import from `@cosys/crypto` and `@cosys/record` goes through `src/deps.ts`, and no other module imports a sibling package. The package imports no application code.
- The package defines no kinds of its own beyond the substrate's. Which kinds exist, which may travel under a grant and which views a grant may name come from the `@cosys/record` registries, which the application fills.
- Rows are inserted if new and never updated, so a repeated delivery does nothing and resuming needs no stored cursor: the cursor is the highest ULID held for each device log. `removeRows` is the only destructive store call, and only revocation and erasure use it.
- Each received row is validated on its own. A row that fails is counted as rejected, and the rest of the batch still applies.
- A view is applied per peer, before sealing. A device forwards only the logs it authors (`authors` is a required option with no default), so a record received from someone else is never shared on.
- The directory is never trusted for keys. A record is signed by the identity it describes and verified before use, and the pairing code catches a substituted key.
- Every revocation report and erasure receipt names what software cannot reach. A receipt is presented as the holder's signed statement, not as proof of deletion.
- `SyncResult.reason` and the relay events carry tags and messages, never keys or tokens.

## The cosys packages

<!-- cosys-packages:start (edit the root README, then node scripts/check-readmes.mjs --write) -->

| Package               | What it is                                                                                                                                                                                                                                     | JSR                                       | npm                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------- |
| `@cosys/crypto`       | Primitives over `@noble`, pinned to exact versions: hashing, signing, ciphers, key agreement, a PIN verifier, base64 and ULIDs.                                                                                                                | [jsr](https://jsr.io/@cosys/crypto)       | [npm](https://www.npmjs.com/package/@cosys/crypto)       |
| `@cosys/record`       | The substrate of an append-only record: timestamps, references and tombstones, signed rows, the registries of kinds, roles and claims, and views.                                                                                              | [jsr](https://jsr.io/@cosys/record)       | [npm](https://www.npmjs.com/package/@cosys/record)       |
| `@cosys/log`          | A typed logger: a closed code catalogue, primitive fields only, a buffered queue that never blocks, a sink the app supplies, and crash capture.                                                                                                | [jsr](https://jsr.io/@cosys/log)          | [npm](https://www.npmjs.com/package/@cosys/log)          |
| `@cosys/qr`           | A QR code encoder with no dependencies: byte mode at level M, versions 1 to 20. It returns the matrix; drawing is yours.                                                                                                                       | [jsr](https://jsr.io/@cosys/qr)           | [npm](https://www.npmjs.com/package/@cosys/qr)           |
| `@cosys/models`       | Models that run on a person's own device: which files to download, their sizes and digests, and the rules of the download. It names no host, opens no connection and runs no model. | [jsr](https://jsr.io/@cosys/models) | [npm](https://www.npmjs.com/package/@cosys/models) |
| `@cosys/peer`         | Sync between devices: identity, pairing, an encrypted wire, a mailbox for delivery while offline, grants, revocation, and erasure with signed receipts.                                                                                        | [jsr](https://jsr.io/@cosys/peer)         | [npm](https://www.npmjs.com/package/@cosys/peer)         |
| `@cosys/mailbox`      | The server side of that mailbox: signed sign-in, five-minute CouchDB tokens that open one mailbox in one direction, and the directory of signed records. It cannot read the mail. No dependencies.                                             | [jsr](https://jsr.io/@cosys/mailbox)      | [npm](https://www.npmjs.com/package/@cosys/mailbox)      |
| `@cosys/piroh`        | Direct, encrypted connections between two devices in Node.js, Bun and Deno, for `@cosys/peer`: they meet through one relay you name and talk directly when their networks allow it. A native addon, installed for you on the common platforms. | [jsr](https://jsr.io/@cosys/piroh)        | [npm](https://www.npmjs.com/package/@cosys/piroh)        |
| `@cosys/posts`        | Posts, reactions, reshares, votes and views as signed rows addressed to an audience.                                                                                                                                                           | [jsr](https://jsr.io/@cosys/posts)        | [npm](https://www.npmjs.com/package/@cosys/posts)        |
| `@cosys/bridge`       | Connects a foreign protocol to the peer network: an inbox, a codec to signed rows that each name their origin, and an outbox. Runs on a server.                                                                                                | [jsr](https://jsr.io/@cosys/bridge)       | [npm](https://www.npmjs.com/package/@cosys/bridge)       |
| `@cosys/plugins`      | A host for WebAssembly plugins: a module runs only if its SHA-256 is the one its manifest pins and it imports only the host functions its manifest grants, one event at a time.                                                                | [jsr](https://jsr.io/@cosys/plugins)      | [npm](https://www.npmjs.com/package/@cosys/plugins)      |
| `@cosys/patro`        | Bikram Sambat dates with no dependencies: AD to BS and back for BS 1970 to 2090, month and year lengths, the fiscal year, and month names in English and Nepali.                                                                               | [jsr](https://jsr.io/@cosys/patro)        | [npm](https://www.npmjs.com/package/@cosys/patro)        |
| `@cosys/meta`         | An SDK for MACER records: records by level, a log that is only ever appended to, merges, models, views, seals and time, with its laws as seeded property tests. No dependencies.                                                               | [jsr](https://jsr.io/@cosys/meta)         | [npm](https://www.npmjs.com/package/@cosys/meta)         |
| `@cosys/cbor`         | Deterministic CBOR, from CBOR.js carried inside the package under its MIT licence, with types for the part the codecs use.                                                                                                                     | [jsr](https://jsr.io/@cosys/cbor)         | [npm](https://www.npmjs.com/package/@cosys/cbor)         |
| `@cosys/prismql`      | Prisma's operations over append-only records, as typed JSON: each is access-checked, and each says whether its answer is settled or which signed commitment it waits for. For Drizzle, Prisma or any SQL driver. | [jsr](https://jsr.io/@cosys/prismql) | [npm](https://www.npmjs.com/package/@cosys/prismql) |
| `@cosys/penlog`       | An append-only database of signed, encrypted records that syncs without a server that decides. Records can be redacted, answers say whether they can still change, and it runs on SQLite, Postgres, RocksDB or DuckDB. It comes with a tutorial. | [jsr](https://jsr.io/@cosys/penlog) | [npm](https://www.npmjs.com/package/@cosys/penlog) |
| `@cosys/inq`          | InQ, the stable database for app developers, built on PenLog: records are added and never changed, every answer says whether it can still change, and devices that write apart come to agree. It comes with a guide. | [jsr](https://jsr.io/@cosys/inq) | [npm](https://www.npmjs.com/package/@cosys/inq) |
| `@cosys/macer`        | The MACER records in TypeScript: types, CBOR codecs over `@cosys/cbor`, validity checks and JSON.                                                                                                                                              | [jsr](https://jsr.io/@cosys/macer)        | [npm](https://www.npmjs.com/package/@cosys/macer)        |
| `@cosys/func`         | A small functional standard library: `pipe`, `Maybe`, `Result`, `List`, `Task`, monoids and groups, and their laws as code that checks them, with a tutorial. No dependencies.                                                                 | [jsr](https://jsr.io/@cosys/func)         | [npm](https://www.npmjs.com/package/@cosys/func)         |
| `@cosys/graphoidal`   | Graphs, hypergraphs and the categories they generate, on `@cosys/func`: search, shortest paths, topological order, paths and walks, with a tutorial.                                                                                           | [jsr](https://jsr.io/@cosys/graphoidal)   | [npm](https://www.npmjs.com/package/@cosys/graphoidal)   |
| `@cosys/parquet`      | Reads local Parquet files, only the columns and rows you name, through a native addon, installed for you on the common platforms.                                                                                                              | [jsr](https://jsr.io/@cosys/parquet)      | [npm](https://www.npmjs.com/package/@cosys/parquet)      |
| `@cosys/arrow-flight` | Starts an Arrow Flight SQL server on this machine over a folder of Parquet files, behind a token, through a native addon, installed for you on the common platforms.                                                                           | [jsr](https://jsr.io/@cosys/arrow-flight) | [npm](https://www.npmjs.com/package/@cosys/arrow-flight) |
| `@cosys/datafusion`   | SQL and Substrait queries over tables you pass in, run by DataFusion through a native addon, installed for you on the common platforms. Queries only.                                                                                          | [jsr](https://jsr.io/@cosys/datafusion)   | [npm](https://www.npmjs.com/package/@cosys/datafusion)   |

<!-- cosys-packages:end -->

## Licence

Apache-2.0. See [LICENSE](./LICENSE).

## More

For further information, support and collaboration, see [cosys.work](https://cosys.work).
