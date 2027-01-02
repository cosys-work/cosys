/**
 * `@cosys/peer` — everything ADR-14 §3 says is the same on either transport.
 *
 * It ships in 1.0 (ADR-11 §The peer network, as amended 2026-09-19), behind each app's one door
 * (`src/lib/peer.ts` in each app). It names no modality: which kinds exist, which travel and which
 * views a grant may name are the registries' in `@cosys/record` (2026-10-21, 2026-10-22).
 *
 * @module
 */
export { certifyTransportKey, deriveSessionKeys, deriveTransportSeed, identityFromSeed, signHello, verifyHello, verifyTransportCertificate, } from './identity.js';
export { attachmentsTravel, companionsOf, FULL_VIEW, projectsItself, scopeKindsOf } from './deps.js';
export { answerPairing, decodeAnswerFrame, decodeDialFrame, dialPairing, encodeAnswerFrame, encodeDialFrame, secretsEqual, } from './pairing-session.js';
export { RELATIONSHIP_ID_BYTES, TAPP_PAY_SALT, caregiverRelationshipId, decodePayPairingMessage, encodePayPairingMessage, opensPayCommitment, payCommitment, payConfirmation, relationshipKey, relationshipSecret, signPayKey, verifyPayKey, } from './pay-pairing.js';
export { artFor, CONFIRMATION_GLYPH, glyphFor } from './glyphs.js';
export { NOSTR_KIND, nostrDeletion, nostrEventId, nostrKeyFrom, nostrPublicKey, nostrSafeText, nostrTextNote, npubOf, signNostrEvent, verifyNostrEvent, } from './nostr.js';
export { CONFIRMATION_DIGITS, CONFIRMATION_EMOJI, CONFIRMATION_EMOJI_COUNT, confirmationCode, createPairingNonce, createPairingSecret, decodePairingInvite, decodePairingMessage, encodePairingInvite, encodePairingMessage, MAX_PAIRING_NAME_BYTES, opensCommitment, pairingCommitment, pairingConfirmation, MAX_SESSION_ADDRESSES, MAX_SESSION_RELAYS, PAIRING_NONCE_BYTES, PAIRING_SECRET_BYTES, PAIRING_URI_PREFIX, } from './pairing.js';
export { MESSAGE_TYPE, ProtocolError, syncEntrySchema, VIEW_NAME_MAX_LENGTH } from './messages.js';
export { chunksOf, createMemoryStore } from './store.js';
export { PeerStreamError } from './transport.js';
export { admitAny, admitDevices, runSession } from './session.js';
export { addressOf, createMemoryMailbox, MAILBOX_HOLD_MS, MAILBOX_ROTATION_DAYS, mailboxKey, mailboxLabel, mailboxLabelsHeld, mailboxLabelsToOpen, openFromMailbox, rememberPublished, sealForMailbox, } from './mailbox.js';
export { CouchClient, CouchError } from './couch/client.js';
export { createCouchMailbox, mailboxDatabaseName, MAX_DEPOSIT_BYTES } from './couch/mailbox.js';
export { depositorEntry, listsDepositor, mailboxPass, pairScope, } from './couch/pair.js';
export { createMailboxStamps, frameDigest, MAILBOX_STAMP_CONTEXT, mailboxStampMessage, mailboxStampTime, } from './mailbox-stamp.js';
export { createProvisioningClient, PILOT_MAILBOX_PREFIX, pilotMailboxName, ProvisioningError, } from './couch/provisioning.js';
export { createPilotClient, openPilotFrame, sealPilotFrame } from './couch/pilot.js';
export { createAdoption } from './adoption.js';
export { createGrant, grantPayloadSchema, grantView, resolveGrant, resolveGrantState, viewForState, } from './grants.js';
export { applyRevocation, createRevocation, honourRevocations, REVOCATION_MODES, revocationPayloadSchema, 
// The one answer to "which rows does a scope name", which a holder of several computers applies
// on receipt too (ADR-35 §8; PLAN M51-11).
withinScope, } from './revocation.js';
export { createErasureRequest, derivedAnswers, RETRAIN_WITHIN_DAYS, ERASURE_ANSWER_DAYS, erasureRequestDigest, erasureRoute, heldRequestId, holdErasure, honourErasure, pendingErasures, readErasureHeld, readErasureReceipt, readErasureRequest, receiptRequestId, receiptRoute, resolveErasures, } from './erasure.js';
// Who may deposit into this account's mailboxes, folded from its own log (ADR-16, 2026-09-24).
export { DEPOSIT_ANSWER_WINDOW_DAYS, depositAllowlist } from './deposits.js';
export { FRAME_LIFE_DAYS } from './frame-life.js';
export { CLINIC_CONSENT_VERSION, CLINIC_ENTRY_MAX_DAYS, CLINIC_INVITE_PREFIX, COUNCIL_FOR, COUNCILS, councilChecked, ENTRY_CHECKS, PROVIDER_TYPES, clinicEntryBytes, clinicEntryProblem, payRailsOf, clinicGrant, decodeClinicInvite, encodeClinicInvite, } from './clinic.js';
export { CLINIC_REVOKED_PREFIX, clinicRevokedBytes, clinicRevokedProblem, decodeClinicRevokedLink, encodeClinicRevokedLink, endedClinics, signedClinicRevokedOf, } from './clinic-revocation.js';
export { bridgeInstanceSeed, readBridgeReceipt, signBridgeRow, verifyBridgeRow, } from './bridge-rows.js';
export { BRIDGE_ENTRY_MAX_DAYS, BRIDGE_INVITE_PREFIX, decodeBridgeInvite, encodeBridgeInvite, bridgeEntryBytes, bridgeEntryProblem, bridgeOfAssertion, bridgePairingAssertion, pairedBridges, PAIRING_CODE, RELAY_URL, RELAYS_MAX, pairingCodeDigest, } from './bridge-directory.js';
export { OPERATOR_ENTRY_MAX_DAYS, OPERATOR_KINDS, operatorEntryBytes, operatorEntryProblem, operatorRevokedBytes, operatorRelayUrls, siteRelayUrl, operatorRevokedProblem, siteEntriesOf, verifiedOperators, verifiedOperatorsAsOf, verifiedSignedOperators, } from './operator-directory.js';
// The order of hosts, and ours per country (ADR-38 §5, call O2; PLAN M58-6).
export { countryMode, dialRelays, listening, ownOperators, phoneCountry, siteRelays, } from './relay-order.js';
// Which of our relays a device uses, when there are several (ADR-15 §9 as amended 2026-12-28).
export { poolDial, poolHomes, relayPoolProblem } from './relay-pool.js';
export { checkForwardedImport, labForwardRoute } from './lab-forward.js';
export { MAX_BATCH_ENTRIES } from './messages.js';
export { agentAssertion, grantsRedistribution, licensedClinicAssertion, revokingAssertion, signAssertion, vettedAssertion, verifyAssertion, } from './assertions.js';
export { mayAct } from './authority.js';
export { INVITATION_PREFIX, readInvitation, vettingOf } from './invitation.js';
export { createDirectoryClient, signDirectoryRecord, verifyDirectoryRecord } from './directory.js';
export { decodeDeskCode, DESK_CODE_PREFIX, encodeDeskCode, MAX_DESK_ADDRESSES, } from './desk-code.js';
export { createIrohPairingCarrier, createIrohTransport, dialTarget, IROH_TRANSPORT_LABEL, irohDeskEndpointId, irohDeskSeed, irohEndpointId, targetEndpointId, } from './iroh.js';
export { NEP_DESK_LABEL, NEP_PHONE_LABEL, nepDeskAuthor, nepDeskSeed, nepPhoneAuthor, nepPhoneSeed, nepShareTopic, } from './nep-keys.js';
export { RELAY_DESK_VERSION, relayDeskBytes, relayDeskToken } from './relay-desk.js';
export { parseRelayAccessKey, RELAY_ACCESS_VERSION, RELAY_TOKEN_PARAM, relayAccessToken, withRelayAccess, } from './relay-access.js';
export { createRelayAccessClient, createRelayPassCache, createRelayTokenSource, DEFAULT_RELAY_ACCESS_MODE, parseRelayAccessMode, parseRelayPass, RELAY_ACCESS_MODES, RELAY_PASS_INTEGRITY_BACKOFF_MS, RELAY_PASS_REFUSED_BACKOFF_MS, RELAY_PASS_RELAY_BACKOFF_MS, RELAY_PASS_RENEW_MARGIN_MS, RELAY_PASS_STEP_TIMEOUT_MS, RelayPassTimeoutError, RelayPassUnavailableError, RELAY_PASS_VERSION, RelayAccessError, } from './relay-pass.js';
export { createLoopbackNetwork } from './loopback.js';
export { encodeHandshake, MAX_BATCH_BYTES, openMessages, packBatch, readHandshake, sealMessages, SESSION_MAGIC, wireRowBytes, } from './wire.js';
export { capabilityCommitment, erasureCapability, requestDigest, signedHolderReceiptSchema, verifyHolderReceipt, } from './holder.js';
// QR triggers (ADR-21 §7; PLAN M22-5): a signed request to open a form, a plugin or a record.
export { decodeTrigger, encodeTrigger, signTrigger, triggerProblem, TRIGGER_MAX_DAYS, TRIGGER_OPENS, TRIGGER_PREFIX, } from './trigger.js';
export { assertBlobKey, assertBlobPrefix, assertDigest, BLOB_STORE_CONFORMANCE, BlobError, createMemoryBlobStores, digestOf, hashing, isBlobKey, } from './blob-store.js';
export { readRenditions, renditionMessages } from './rendition.js';
export { SOMA_PAY_SALT, cosignAsBusiness, cosignProblems, payIdentitySecret, payKeyOf, requestFromQuote, } from './pay-business.js';
export { cosignPayRequest, forwardPayStatus, mayForwardPay, payRecipients, payRoute, payRow, readPayRow, signPayStatus, signedByRelationship, verifyPayDraft, verifyPayOpen, verifyPayRequest, verifyPayRequestFrom, verifyPayStatus, verifyPayStatusFrom, } from './pay-rows.js';
// The network primitive (ADR-35 §12; PLAN M51-18): a group of devices on one roster, the stable
// point over it, length and JSON frames over a stream, catching up on append-only logs, and
// dialling known addresses first. The clinic's desks are its first user; TApp's family the next.
export { activeEndpoints, foldRoster, onRosterAtAll, signRosterRow, verifyRosterRow, } from './group/roster.js';
// One identity across her apps (ADR-34 §4 as amended 2026-11-08; PLAN M48-2): the account's
// installs, each with a key of its own on a list the account key signs, and the link that adds one.
export { actsForAccount, foldInstalls, signInstallRow, verifyInstallRow } from './account/installs.js';
export { foldRotations, signedInChain, signRotation, verifyRotation } from './account/rotation.js';
// Her guardians vouch for a new key when the old one is lost (the patient app's ADR-03 S11b): her
// guardian list, a recovery with the guardians' vouches, a refusal by the lost key, and her chain
// with rotations and the recoveries that stand.
export { DEFAULT_WAIT_DAYS, foldChain, listInForce, MAX_GUARDIANS, MIN_WAIT_DAYS, recoveryStanding, signGuardianList, signRecovery, signRefusal, signVouch, verifyGuardianList, verifyRecoveryClaim, verifyRefusal, verifyVouch, withVouch, } from './account/guardians.js';
// PLAN M61-10 (ADR-37 §12 T1 as corrected): which nep authors write the account's rows on topics,
// a join per device and a retire with a cutoff per log, folded the same in any order.
export { foldNepAuthors, nepCutoff, nepRowStanding, signNepAuthorRow, verifyNepAuthorRow, } from './account/nep-authors.js';
export { createLinkNonce, decodeLinkMessage, encodeLinkMessage, LINK_URI_PREFIX, linkCommitment, linkConfirmation, opensLinkCommitment, } from './account/link.js';
// What a linked install asks the account for, and the key-holding install's answer (ADR-34 §7, call
// C3; PLAN M54-5).
export { decideRequest, isRequestAnswer, REQUESTED_ACTS, signAccountRequest, verifyAccountRequest, } from './account/requests.js';
// Where a pairing stands once its code was confirmed (PLAN M50-7): waiting, stands or ended.
export { pairingStanding } from './pairing-standing.js';
export { stableAge, stablePoint } from './group/stable-point.js';
export { FrameError, framedChannel, MAX_FRAME_BYTES } from './group/framed.js';
export { logDigest, logHeld, sendFrom } from './group/logs.js';
export { KNOWN_QUIET_MS, knownFirst } from './group/known-first.js';
// Payload versions: the downgrade as a view (ADR-02 §4 as amended; PLAN M30-5).
export { downgradeView } from './versions.js';
// A derived artifact's inputs, and the erasure lookup (ADR-27 §3, rule 2; PLAN M28-2).
export { inclusionProof, manifestRoot, verifyInclusion, wasInput } from './manifest.js';
export { openCohortKey, sealCohortKey } from './cohort-key.js';
export { MAX_RELAY_OFFERS, offeredRelays, offeredRelayUrl, RELAY_OFFER_MAX_MS, relayOfferBytes, relayOfferProblem, signRelayOffer, } from './relay-offer.js';
