/**
 * The server side of `@cosys/peer`'s mailbox: signed sign-in, tokens for CouchDB, and the directory of
 * signed records. {@link createMailboxService} makes it, and `main.ts` runs it from an environment.
 *
 * @module
 */

export { addressKey, callerKey, readTrustedProxies, UNKNOWN_ADDRESS } from './address.ts';
export {
  directoryRecordBytes,
  verifySignedRecord,
  type DirectoryRecord,
  type Offer,
  type SignedRecord,
} from './record.ts';
export { DESIGN_DOCUMENT, FRAME_WINDOW_MS, VALIDATE_DOC_UPDATE } from './rules.ts';
export {
  createMailboxService,
  DEPOSIT_QUOTA,
  depositorEntry,
  MAILBOXES_PER_ADDRESS_PER_DAY,
  MAX_BODY_BYTES,
  pairingCodeDigest,
  pairName,
  type Answer,
  type Challenge,
  type CouchAnswer,
  type Extension,
  type MailboxService,
  type MailboxServiceOptions,
  type ServiceRequest,
  type ServiceTools,
} from './service.ts';
export {
  challengeBytes,
  mintToken,
  newNonce,
  verifyChallenge,
  type ChallengeParts,
  type Role,
} from './tokens.ts';
export {
  createStamper,
  MAX_STAMPS_PER_REQUEST,
  STAMP_CONTEXT,
  stampMessage,
  stampRequestDigests,
  verifyMailboxStamp,
  type MailboxStamp,
  type Stamper,
} from './stamp.ts';
