# Changelog

A version here is the release of this package that carries the change. Up to 1.3.2 every `@cosys`
package was released at one version. Since then each has its own, and a release of `@cosys/crypto` or
`@cosys/record` gives them all the same one.

The entries up to 1.3.2 also name changes in the other packages.

## 1.4.0

- **Four archetypes that are joins** (`levels.ts`, `archetype.ts`). `least` is the least of numbers, `any`
  is true once one record says so, `every` is true while all do, and `ranked` is the object with the
  highest number in `rank`. None ever needs a seal. Their merges are `minMerge`, `anyMerge`, `everyMerge`
  and `rankedMerge`. They come last in `ARCHETYPES`, so nothing declared before changes.
- **A `match` over every archetype needs the four new cases** before it compiles, and a kind of your own
  can no longer be called `least`, `any`, `every` or `ranked`.

## 1.3.3

- **`@cosys/record`: four kinds in the kernel map** (`kernel-ops.ts`). `clinic:operation_note` and
  `clinic:transfer` (an operation's note and a move between wards) and `clinic:kept_record` (a record a
  clinic keeps and hands her phone) are each an `emit`. `handover_answer`, her answer taking or leaving
  that record, is a `consent`, as a grant is. A release of `@cosys/record` gives every package this
  version.

## 1.3.2

- **`@cosys/peer`: a service that stamps nothing is left unasked for an hour** (`mailbox-stamp.ts`).
  Until its stamping seed is set, a service answers `POST /stamp` with 404, and every deposit asked
  again. `createMailboxStamps` now remembers a 404 for each service, across every stamper made for it
  in the process, and answers null without a request for an hour, then asks once more, so a service
  that gains a key is picked up within the hour. Any other refusal, or a network failure, is asked
  again next time. `rememberMs`, `now` and `refusals` are options for a test.
- **`@cosys/mailbox`: a frame left with a pairing code carries a receipt stamp** (`service.ts`). The
  service writes that frame itself, so no depositor could ask `POST /stamp` for it. When the service
  holds a stamping key, it now stamps the frame's digest with its clock as it writes it. Without a key,
  the frame goes without a stamp, as before.

## 1.3.1

- **Fix, `@cosys/mailbox`: the mailbox takes a stamped frame** (`rules.ts`). In 1.3.0 the rules CouchDB
  runs on every write refused any field beside the frame, so a deposit carrying the 1.3.0 receipt stamp
  was refused. A stamp is now taken when it holds its four fields (digest, time, key and signature), each
  bounded in size, and any other field is still refused. An existing mailbox takes the new rules the next
  time the service opens it for a sender or sweeps it.

## 1.3.0

- **`@cosys/mailbox`: a receipt stamp** (`stamp.ts`). `POST /stamp` signs the digests of frames a
  sender is about to deposit with the service's own Ed25519 key and its clock, and `GET /stamp` gives
  that key. The key is a 32-byte seed, in hex, at the path `MAILBOX_STAMPING_KEY` names; without it the
  service stamps nothing, as before. The service reads nothing of a frame: a stamp says only that
  somebody held those bytes by then, which is what a receiver needs to date a row its writer backdated.
- **`@cosys/peer`: frames carry the stamp** (`mailbox-stamp.ts`). `createCouchMailbox` takes a `stamp`
  option (`createMailboxStamps`) and keeps the stamp beside the frame; a stamp that fails leaves the frame
  to go without one. `MailboxItem.stamp` gives it back unchecked, and `mailboxStampTime` checks it
  against the frame and the keys the receiver trusts.

## 1.1.2

- **Security, `@cosys/mailbox`: the signing key is not printed at startup** (`main.ts`). When
  `MAILBOX_SIGNING_KEY` held the key itself and not its path, the error repeated the key. A refused
  setting is now named, and its value is never repeated. If you ever started the service that way, make
  a new key pair.
- `@cosys/peer`, `@cosys/mailbox`, `@cosys/bridge`: trimming the slashes at the end of a server's
  address no longer slows down on a long run of them.

## 1.1.1

- **`@cosys/record`: six clinic kinds in the kernel map** (`kernel-ops.ts`). `clinic:encounter`,
  `clinic:enrolment`, `clinic:problem`, `clinic:service_request` and `clinic:visit` are each an
  `emit`, and `clinic:reopen`, an appeal body's reopen of a decision (tda's ADR-39 §5), is an
  `approve`, as the veto and the dispute are. No other change.

## 1.1.0

- **`@cosys/peer`: guardian records** (`account/guardians.ts`). Her guardians, people she paired
  with, vouch for a new key when her old one is lost: the list she signs, each guardian's vouch, and
  the recovery that counts once enough vouch and a waiting window passes. Test vectors in
  `guardians-vectors-v1.json`.
- **`@cosys/peer`: a directory record says its key has moved** (`DirectoryRecord.movedTo`). It is the
  rotation record both keys signed, covered by the record's signature, and believed only as a
  rotation from the record's own key that verifies. A record without it has the bytes it had. A
  directory service verifies records carrying it only from this release on.
- **`@cosys/prismql`:** `deletionRequest` states its type.

## 1.0.0

- **Levels as values** (`levels`). `concept`, `metatype`, `archetype`, `one` and `many` declare them;
  `versioned`, `product`, `allOf`, `extend`, `path` and `andThen` compose them; `match` takes one apart
  and does not compile while a case is missing.
- **Your own metatypes and archetypes**, in a concept's `kinds`, with rules on what a record holds. They
  cannot change how records merge. `Registry` applies the rules.
- **`versioned`**, a kernel archetype for concepts whose records have versions, and **`product`**, one
  with parts that each merge their own way (`productMerge`).
- **Changed:** `Metatype` and `Archetype` are tagged unions now. Plain names still work where a concept is
  declared and in `needsSeal`; their types are `MetatypeName` and `ArchetypeName`. `ruleOf` gives the rule
  of any archetype, where `ARCHETYPE_RULES` has the plain ones.

## 0.3.0 (2026-12-26): breaking, while 0.x

- **The condenser** (`cond`), MA's first operator: a view as a fold whose values combine by a
  `Merge`. `coordination` reads `free` (a join), `once` (a sum: each record counted once) or
  `sealed` (order-dependent) off the merge; `condenseDeliveries` and `condenseApart` read a stream or
  two parts held apart. `condenserLaws` checks the merge, order and repeats, and that a split
  condensed apart and combined gives the whole.
- **The UDM step** (`effect.ts`): `StepOutcome` is a response, an effect or a `Deferral`, which names
  the operation, its seal kind and what the seal is about. `stepOutcome` defers every sealed
  operation without emitting; `releases` says whether arrived seals release a deferral.
- **Translations as lenses** (ADR-37 §12, L2, on the MACER side). `putLog` writes a target log
  back through a co-signed translation and keeps the source records it does not map
  (`complementOf`), so `getPut` and `putGet` hold on whole logs; `lensLaws` checks both as seeded
  laws. A read-only translation is checked by `injective` and `injectiveLaw`. `bodyLens` hands one
  concept's body map to `@cosys/record`'s lens-law kit in the shape its payload lenses use.
- **A lease's window is read by witnessed time.** `sealCounts`' third argument is now `witnessed`,
  the stamps of a witness rule's witnesses or an epoch seal every party co-signed, in place of
  `signedAt`. A signer could backdate the time it wrote, so a lease no longer counts on it; with no
  witnessed time a lease's seal does not count.
- **`witnessedWithin`**: whether `need` of a witness rule's witnesses stamped inside a window, each
  counted once. Stamps only add, so a seal that fell inside never falls out; on a window with no
  start it agrees with `sealCounts`' sealed time.
- **`witnessedWithin`'s options**: `keeper`, the witness rule's own window, and `parties`, the
  seal's signer and everyone the sealed rule names, whose stamps never count. It is fixed by the
  rule, so a seal that counted never stops counting when a party co-signs later. A lease passes its
  lessee, a caller placing a quorum's seal passes the quorum's parties and the seal's signer, and
  `Witnessed`'s stamps take an optional `keeper`.
- **`Attestation.kind`** (optional, `signed`): what produced a witness's stamp. A trusted timestamp
  (RFC 3161) is a kind to come. The count never reads it.
