/**
 * The server side of `@cosys/peer`'s mailbox: signed sign-in, tokens for CouchDB, and the directory of
 * signed records. {@link createMailboxService} makes it, and `main.ts` runs it from an environment.
 *
 * @module
 */
export { addressKey, callerKey, readTrustedProxies, UNKNOWN_ADDRESS } from "./address.js";
export { directoryRecordBytes, verifySignedRecord, } from "./record.js";
export { DESIGN_DOCUMENT, FRAME_WINDOW_MS, VALIDATE_DOC_UPDATE } from "./rules.js";
export { createMailboxService, DEPOSIT_QUOTA, depositorEntry, MAILBOXES_PER_ADDRESS_PER_DAY, MAX_BODY_BYTES, pairingCodeDigest, pairName, } from "./service.js";
export { challengeBytes, mintToken, newNonce, verifyChallenge, } from "./tokens.js";
export { createStamper, MAX_STAMPS_PER_REQUEST, STAMP_CONTEXT, stampMessage, stampRequestDigests, verifyMailboxStamp, } from "./stamp.js";
