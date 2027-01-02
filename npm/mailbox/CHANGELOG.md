# Changelog

## 2.0.0

- **Breaking: a record no longer says who may write to its owner.** `deposits`, and the members of each
  group, are entries that only the two people concerned can make or recognise. Anybody may read a
  record, and until now it listed their keys.
- **Breaking: a mailbox is named so that only its two people can work the name out.** CouchDB answers
  differently about a database that exists, so a name made of two keys told anybody who knew them that
  the two write to each other.
- `POST /token` therefore takes `pass`, the secret both are made with, and for a collector `depositor`, whom the mailbox
  is for. `@cosys/peer` 2.0.0 sends them. Use the two together: an older client gets no token, and a
  mailbox made before is not read again. `depositorEntry` checks a pass in a route of your own.
- A record with `movedTo`, which says that its owner has moved to another key, is stored. It was refused
  as unsigned.

## 1.1.2

- **Security: the signing key is not printed at startup.** When `MAILBOX_SIGNING_KEY` held the key itself
  and not its path, the error repeated the key. A refused setting is now named, and its value is never
  repeated. If you ever started the service that way, make a new key pair.

## 0.6.4

- **Breaking: `POST /deposit` takes a pairing code, and `POST /token` no longer does.** The service writes
  the code's one frame itself. A token made its holder a member of the intake, who could read what others
  left there and write without end. The code is spent only when the frame is stored.
- **A frame carries only its sender, its bytes and its date.** Another field, an attached file or a name over
  128 characters is refused, since nothing bounded their size. Set `max_document_size` in CouchDB too: the
  README says why.
- A directory record dated over a week ahead is refused. One already held gives way to the next right one,
  so a device whose clock was fast can publish again.

## 0.6.2

- The first release npm accepts from the public repository's workflow itself, with no stored token. No
  change in code.

## 0.6.1

- First release: the service, as a program and as a library.
