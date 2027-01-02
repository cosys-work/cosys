/**
 * `@cosys/peer` — everything ADR-14 §3 says is the same on either transport.
 *
 * It ships in 1.0 (ADR-11 §The peer network, as amended 2026-09-19), behind each app's one door
 * (`src/lib/peer.ts` in each app). It names no modality: which kinds exist, which travel and which
 * views a grant may name are the registries' in `@cosys/record` (2026-10-21, 2026-10-22).
 *
 * @module
 */

export type { DeviceIdentity, SessionKeys, HandshakeHalf } from './identity.ts';
export {
  certifyTransportKey,
  deriveSessionKeys,
  deriveTransportSeed,
  identityFromSeed,
  signHello,
  verifyHello,
  verifyTransportCertificate,
} from './identity.ts';

// The views a grant may name are registered by modalities (`@cosys/record/views`); the health
// ones, and the band arithmetic behind them, are `@tapp/record`'s `views.ts` since 2026-10-22.
// What the substrate itself has: the full view, and the questions every view answers.
export type { RowView, RowView as PeerView, ViewContext } from './deps.ts';
export { attachmentsTravel, companionsOf, FULL_VIEW, projectsItself, scopeKindsOf } from './deps.ts';

export type {
  ConfirmationCode,
  ConfirmationEmoji,
  PairingInvite,
  PairingMessage,
  SessionInvite,
} from './pairing.ts';
export type { AnswerFrame, DialFrame, DialOutcome, SessionRefusal } from './pairing-session.ts';
export {
  answerPairing,
  decodeAnswerFrame,
  decodeDialFrame,
  dialPairing,
  encodeAnswerFrame,
  encodeDialFrame,
  secretsEqual,
} from './pairing-session.ts';
export type { PayCode, PayPairingMessage } from './pay-pairing.ts';
export {
  RELATIONSHIP_ID_BYTES,
  TAPP_PAY_SALT,
  caregiverRelationshipId,
  decodePayPairingMessage,
  encodePayPairingMessage,
  opensPayCommitment,
  payCommitment,
  payConfirmation,
  relationshipKey,
  relationshipSecret,
  signPayKey,
  verifyPayKey,
} from './pay-pairing.ts';
export { artFor, CONFIRMATION_GLYPH, glyphFor } from './glyphs.ts';
export type { NostrEvent, NostrKind } from './nostr.ts';
export {
  NOSTR_KIND,
  nostrDeletion,
  nostrEventId,
  nostrKeyFrom,
  nostrPublicKey,
  nostrSafeText,
  nostrTextNote,
  npubOf,
  signNostrEvent,
  verifyNostrEvent,
} from './nostr.ts';
export {
  CONFIRMATION_DIGITS,
  CONFIRMATION_EMOJI,
  CONFIRMATION_EMOJI_COUNT,
  confirmationCode,
  createPairingNonce,
  createPairingSecret,
  decodePairingInvite,
  decodePairingMessage,
  encodePairingInvite,
  encodePairingMessage,
  MAX_PAIRING_NAME_BYTES,
  opensCommitment,
  pairingCommitment,
  pairingConfirmation,
  MAX_SESSION_ADDRESSES,
  MAX_SESSION_RELAYS,
  PAIRING_NONCE_BYTES,
  PAIRING_SECRET_BYTES,
  PAIRING_URI_PREFIX,
} from './pairing.ts';

export type { Cursor, Message, SyncEntry, AttachmentBody } from './messages.ts';
export { MESSAGE_TYPE, ProtocolError, syncEntrySchema, VIEW_NAME_MAX_LENGTH } from './messages.ts';

export type { PeerStore, RowApplyResult } from './store.ts';
export { chunksOf, createMemoryStore } from './store.ts';

export type { ConnectionPath, PeerReach, PeerStream, PeerTransport } from './transport.ts';
export { PeerStreamError } from './transport.ts';

export type { AdmitRow, CataloguePort, SessionOptions, SyncResult } from './session.ts';
export { admitAny, admitDevices, runSession } from './session.ts';

export type {
  Mailbox,
  MailboxAddress,
  MailboxDelivery,
  MailboxItem,
  MailboxKey,
  MailboxReceipt,
} from './mailbox.ts';
export {
  addressOf,
  createMemoryMailbox,
  MAILBOX_HOLD_MS,
  MAILBOX_ROTATION_DAYS,
  mailboxKey,
  mailboxLabel,
  mailboxLabelsHeld,
  mailboxLabelsToOpen,
  openFromMailbox,
  rememberPublished,
  sealForMailbox,
} from './mailbox.ts';

export type { CouchClientOptions, TokenSource } from './couch/client.ts';
export { CouchClient, CouchError } from './couch/client.ts';
export type { CouchMailboxOptions, MailboxScope } from './couch/mailbox.ts';
export { createCouchMailbox, mailboxDatabaseName, MAX_DEPOSIT_BYTES } from './couch/mailbox.ts';
export {
  depositorEntry,
  listsDepositor,
  mailboxPass,
  pairScope,
  type MailboxPair,
} from './couch/pair.ts';
export {
  createMailboxStamps,
  frameDigest,
  MAILBOX_STAMP_CONTEXT,
  mailboxStampMessage,
  mailboxStampTime,
  type MailboxStamp,
} from './mailbox-stamp.ts';
export type {
  ErasureAnswer,
  MailboxRole,
  IntakeTarget,
  MailboxTarget,
  ProvisioningClient,
  ProvisioningOptions,
  RelayPassProof,
  IdentityKey,
  PilotKey,
  SigningKey,
} from './couch/provisioning.ts';
export {
  createProvisioningClient,
  PILOT_MAILBOX_PREFIX,
  pilotMailboxName,
  ProvisioningError,
} from './couch/provisioning.ts';
export type { PilotClient, PilotClientOptions, PilotDepositResult } from './couch/pilot.ts';
export { createPilotClient, openPilotFrame, sealPilotFrame } from './couch/pilot.ts';

export { createAdoption } from './adoption.ts';
export type { GrantPayload, GrantState } from './grants.ts';
export {
  createGrant,
  grantPayloadSchema,
  grantView,
  resolveGrant,
  resolveGrantState,
  viewForState,
} from './grants.ts';

export type {
  RevocationMode,
  RevocationPayload,
  RevocationReport,
  RevocationScope,
} from './revocation.ts';
export {
  applyRevocation,
  createRevocation,
  honourRevocations,
  REVOCATION_MODES,
  revocationPayloadSchema,
  // The one answer to "which rows does a scope name", which a holder of several computers applies
  // on receipt too (ADR-35 §8; PLAN M51-11).
  withinScope,
} from './revocation.ts';

export type {
  ErasureHeldPayload,
  ErasureHolder,
  ErasureReceiptPayload,
  ErasureRequestPayload,
  ErasureState,
  ErasureStatus,
  HeldArtifact,
  HolderDetails,
} from './erasure.ts';
export {
  createErasureRequest,
  derivedAnswers,
  RETRAIN_WITHIN_DAYS,
  ERASURE_ANSWER_DAYS,
  erasureRequestDigest,
  erasureRoute,
  heldRequestId,
  holdErasure,
  honourErasure,
  pendingErasures,
  readErasureHeld,
  readErasureReceipt,
  readErasureRequest,
  receiptRequestId,
  receiptRoute,
  resolveErasures,
} from './erasure.ts';

// Who may deposit into this account's mailboxes, folded from its own log (ADR-16, 2026-09-24).
export { DEPOSIT_ANSWER_WINDOW_DAYS, depositAllowlist } from './deposits.ts';
export { FRAME_LIFE_DAYS } from './frame-life.ts';

// The clinic-shaped peer (ADR-17 §1). Exported from the package for its own tests and for the
// clinic node; `scripts/check-peer-fence.mjs` fails if any of these names appears under `src/`.
export type {
  ClinicDirectoryEntry,
  ClinicDirectoryEntryV1,
  ClinicDirectoryEntryV2,
  ClinicDirectoryEntryV3,
  CouncilCode,
  EntryCheck,
  ProviderType,
  ClinicEntryProblem,
  ClinicInvite,
  ClinicInviteDesk,
  ClinicInvitePairing,
  ClinicShare,
  SignedClinicEntry,
} from './clinic.ts';
export {
  CLINIC_CONSENT_VERSION,
  CLINIC_ENTRY_MAX_DAYS,
  CLINIC_INVITE_PREFIX,
  COUNCIL_FOR,
  COUNCILS,
  councilChecked,
  ENTRY_CHECKS,
  PROVIDER_TYPES,
  clinicEntryBytes,
  clinicEntryProblem,
  payRailsOf,
  clinicGrant,
  decodeClinicInvite,
  encodeClinicInvite,
} from './clinic.ts';

// A clinic's listing, ended by the directory key (ADR-20 open question 1, C3; 2026-11-02). Not
// `clinic.ts`: it pairs nobody, so the fence's one-route rule is not about it.
export type {
  ClinicRevokedProblem,
  ClinicRevokedStatement,
  SignedClinicRevoked,
} from './clinic-revocation.ts';
export {
  CLINIC_REVOKED_PREFIX,
  clinicRevokedBytes,
  clinicRevokedProblem,
  decodeClinicRevokedLink,
  encodeClinicRevokedLink,
  endedClinics,
  signedClinicRevokedOf,
} from './clinic-revocation.ts';

// The clinic's signed rows and the patient's replies (ADR-20 §4, §6; PLAN M14-1) are the clinic
// modality's code, `@tapp/record`'s `clinic-rows.ts` since 2026-10-22.

// A bridge's signed rows (ADR-22 §3; PLAN M19-2): the bridge signs, the patient's phone checks.
export type { BridgeRowHeader, BridgeRowRefusal, BridgeSigner } from './bridge-rows.ts';
export {
  bridgeInstanceSeed,
  readBridgeReceipt,
  signBridgeRow,
  verifyBridgeRow,
} from './bridge-rows.ts';
// Pairing a bridge: the operator's signed entry, and what the phone's check takes (PLAN M19-3).
export type {
  BridgeDirectoryEntry,
  BridgeEntryProblem,
  BridgeInvite,
  SignedBridgeEntry,
} from './bridge-directory.ts';
export {
  BRIDGE_ENTRY_MAX_DAYS,
  BRIDGE_INVITE_PREFIX,
  decodeBridgeInvite,
  encodeBridgeInvite,
  bridgeEntryBytes,
  bridgeEntryProblem,
  bridgeOfAssertion,
  bridgePairingAssertion,
  pairedBridges,
  PAIRING_CODE,
  RELAY_URL,
  RELAYS_MAX,
  pairingCodeDigest,
} from './bridge-directory.ts';
// Hosts others run, listed and signed (ADR-38 §3 and §4; PLAN M58-2): operator entries, their
// revocations, and the site relays a provider's listing carries.
export type {
  OperatorEntry,
  OperatorEntryProblem,
  OperatorKind,
  OperatorMailbox,
  OperatorModels,
  OperatorRelay,
  OperatorRevokedProblem,
  OperatorRevokedStatement,
  RevocationList,
  SignedOperatorEntry,
  SignedOperatorRevoked,
} from './operator-directory.ts';
export {
  OPERATOR_ENTRY_MAX_DAYS,
  OPERATOR_KINDS,
  operatorEntryBytes,
  operatorEntryProblem,
  operatorRevokedBytes,
  operatorRelayUrls,
  siteRelayUrl,
  operatorRevokedProblem,
  siteEntriesOf,
  verifiedOperators,
  verifiedOperatorsAsOf,
  verifiedSignedOperators,
} from './operator-directory.ts';
// The order of hosts, and ours per country (ADR-38 §5, call O2; PLAN M58-6).
export {
  countryMode,
  dialRelays,
  listening,
  ownOperators,
  phoneCountry,
  siteRelays,
} from './relay-order.ts';
export type { CountryMode, CountryModes, Listening } from './relay-order.ts';
// Which of our relays a device uses, when there are several (ADR-15 §9 as amended 2026-12-28).
export { poolDial, poolHomes, relayPoolProblem } from './relay-pool.ts';
export type { PoolRelay } from './relay-pool.ts';
// Lab results through the patient (ADR-15 §4, ADR-22 §3 as amended 2026-11-02; PLAN M27-2): the
// phone forwards a lab's import whole to a clinic, and the clinic checks it against the entry beside it.
export type { ForwardCheck, ForwardRefusal, LabForwardOptions } from './lab-forward.ts';
export { checkForwardedImport, labForwardRoute } from './lab-forward.ts';
export { MAX_BATCH_ENTRIES } from './messages.ts';

// Assertions (ADR-23 §5; PLAN M20-4): signed claims with no number in them.
export type { AssertionContext, AssertionRefusal } from './assertions.ts';
export {
  agentAssertion,
  grantsRedistribution,
  licensedClinicAssertion,
  revokingAssertion,
  signAssertion,
  vettedAssertion,
  verifyAssertion,
} from './assertions.ts';

// Whether a key may do an act, checked by whoever receives it (ADR-49 §5).
export type { Act, ActContext, ActRefusal, ActVerdict } from './authority.ts';
export { mayAct } from './authority.ts';

// The public posts app's invitation and vetting, read (ADR-25 §3; SOMA WP-3).
export type { Invitation, Vetting } from './invitation.ts';
export { INVITATION_PREFIX, readInvitation, vettingOf } from './invitation.ts';

export type {
  DirectoryClient,
  DirectoryIntake,
  DirectoryRecord,
  DirectoryClientOptions,
} from './directory.ts';
export { createDirectoryClient, signDirectoryRecord, verifyDirectoryRecord } from './directory.ts';

export type {
  IrohBiStream,
  IrohBinding,
  IrohConnection,
  IrohEndpoint,
  IrohTransport,
  IrohTransportOptions,
  PairingCarrier,
} from './iroh.ts';
export {
  decodeDeskCode,
  DESK_CODE_PREFIX,
  encodeDeskCode,
  MAX_DESK_ADDRESSES,
  type DeskCode,
} from './desk-code.ts';
export {
  createIrohPairingCarrier,
  createIrohTransport,
  dialTarget,
  IROH_TRANSPORT_LABEL,
  irohDeskEndpointId,
  irohDeskSeed,
  irohEndpointId,
  targetEndpointId,
} from './iroh.ts';
export {
  NEP_DESK_LABEL,
  NEP_PHONE_LABEL,
  nepDeskAuthor,
  nepDeskSeed,
  nepPhoneAuthor,
  nepPhoneSeed,
  nepShareTopic,
} from './nep-keys.ts';

export type { RelayAccessKey } from './relay-access.ts';
export { RELAY_DESK_VERSION, relayDeskBytes, relayDeskToken } from './relay-desk.ts';
export {
  parseRelayAccessKey,
  RELAY_ACCESS_VERSION,
  RELAY_TOKEN_PARAM,
  relayAccessToken,
  withRelayAccess,
} from './relay-access.ts';

export type {
  IntegrityProvider,
  RelayAccessEvent,
  RelayAccessMode,
  RelayPassCache,
  RelayAccessClientOptions,
  HeldPass,
  RelayAccessRoutes,
  RelayPassGrant,
  RelayPassStore,
  RelayTokenSource,
  RelayTokenSourceOptions,
} from './relay-pass.ts';
export {
  createRelayAccessClient,
  createRelayPassCache,
  createRelayTokenSource,
  DEFAULT_RELAY_ACCESS_MODE,
  parseRelayAccessMode,
  parseRelayPass,
  RELAY_ACCESS_MODES,
  RELAY_PASS_INTEGRITY_BACKOFF_MS,
  RELAY_PASS_REFUSED_BACKOFF_MS,
  RELAY_PASS_RELAY_BACKOFF_MS,
  RELAY_PASS_RENEW_MARGIN_MS,
  RELAY_PASS_STEP_TIMEOUT_MS,
  RelayPassTimeoutError,
  RelayPassUnavailableError,
  RELAY_PASS_VERSION,
  RelayAccessError,
} from './relay-pass.ts';

export type { LoopbackNetwork, LoopbackFaults } from './loopback.ts';
export { createLoopbackNetwork } from './loopback.ts';

export {
  encodeHandshake,
  MAX_BATCH_BYTES,
  openMessages,
  packBatch,
  readHandshake,
  sealMessages,
  SESSION_MAGIC,
  wireRowBytes,
} from './wire.ts';

// A holder's erasure receipt, checked on the phone (ADR-17 §10, 2026-09-27).
export type { HolderPins, HolderReceipt, ReceiptCheck, SignedHolderReceipt } from './holder.ts';
export {
  capabilityCommitment,
  erasureCapability,
  requestDigest,
  signedHolderReceiptSchema,
  verifyHolderReceipt,
} from './holder.ts';

// QR triggers (ADR-21 §7; PLAN M22-5): a signed request to open a form, a plugin or a record.
export {
  decodeTrigger,
  encodeTrigger,
  signTrigger,
  triggerProblem,
  TRIGGER_MAX_DAYS,
  TRIGGER_OPENS,
  TRIGGER_PREFIX,
} from './trigger.ts';
export type { SignedTrigger, Trigger, TriggerOpen, TriggerProblem } from './trigger.ts';

// The one interface over attachment bytes (ADR-15 §5 as amended 2026-10-30; PLAN M26-2).
export type {
  BlobConformanceCase,
  BlobErrorCode,
  BlobPut,
  BlobStore,
  BlobStoreHarness,
} from './blob-store.ts';
export {
  assertBlobKey,
  assertBlobPrefix,
  assertDigest,
  BLOB_STORE_CONFORMANCE,
  BlobError,
  createMemoryBlobStores,
  digestOf,
  hashing,
  isBlobKey,
} from './blob-store.ts';

// The preview rendition's frame (ADR-15 §5 as amended 2026-10-30; PLAN M26-4).
export type { ReadRendition } from './rendition.ts';
export { readRenditions, renditionMessages } from './rendition.ts';
export type { RenditionBody } from './messages.ts';

// A business taking payment by request (ADR-28 calls 6, 19, 21): one set of rules for a SOMA
// persona and a business's own desk app.
export type { CosignProblem } from './pay-business.ts';
export {
  SOMA_PAY_SALT,
  cosignAsBusiness,
  cosignProblems,
  payIdentitySecret,
  payKeyOf,
  requestFromQuote,
} from './pay-business.ts';

// The `pay:` class on the wire (ADR-28 §11; PLAN M31-4): rows, the checks a phone makes, and who
// may be sent which.
export type { PayRowRead, PayRowRefusal, PayWriter } from './pay-rows.ts';
export {
  cosignPayRequest,
  forwardPayStatus,
  mayForwardPay,
  payRecipients,
  payRoute,
  payRow,
  readPayRow,
  signPayStatus,
  signedByRelationship,
  verifyPayDraft,
  verifyPayOpen,
  verifyPayRequest,
  verifyPayRequestFrom,
  verifyPayStatus,
  verifyPayStatusFrom,
} from './pay-rows.ts';

// The network primitive (ADR-35 §12; PLAN M51-18): a group of devices on one roster, the stable
// point over it, length and JSON frames over a stream, catching up on append-only logs, and
// dialling known addresses first. The clinic's desks are its first user; TApp's family the next.
export {
  activeEndpoints,
  foldRoster,
  onRosterAtAll,
  signRosterRow,
  verifyRosterRow,
} from './group/roster.ts';
export type {
  RosterContext,
  RosterFields,
  RosterKind,
  RosterMember,
  RosterRow,
} from './group/roster.ts';
// One identity across her apps (ADR-34 §4 as amended 2026-11-08; PLAN M48-2): the account's
// installs, each with a key of its own on a list the account key signs, and the link that adds one.
export { actsForAccount, foldInstalls, signInstallRow, verifyInstallRow } from './account/installs.ts';
export { foldRotations, signedInChain, signRotation, verifyRotation } from './account/rotation.ts';
export type { RotationChain, RotationFields, RotationRow } from './account/rotation.ts';
// Her guardians vouch for a new key when the old one is lost (the patient app's ADR-03 S11b): her
// guardian list, a recovery with the guardians' vouches, a refusal by the lost key, and her chain
// with rotations and the recoveries that stand.
export {
  DEFAULT_WAIT_DAYS,
  foldChain,
  listInForce,
  MAX_GUARDIANS,
  MIN_WAIT_DAYS,
  recoveryStanding,
  signGuardianList,
  signRecovery,
  signRefusal,
  signVouch,
  verifyGuardianList,
  verifyRecoveryClaim,
  verifyRefusal,
  verifyVouch,
  withVouch,
} from './account/guardians.ts';
export type {
  GuardianList,
  GuardianListFields,
  Recovery,
  RecoveryFields,
  RecoveryStanding,
  Refusal,
  Vouch,
} from './account/guardians.ts';
export type { Install, InstallKind, InstallRow } from './account/installs.ts';
// PLAN M61-10 (ADR-37 §12 T1 as corrected): which nep authors write the account's rows on topics,
// a join per device and a retire with a cutoff per log, folded the same in any order.
export {
  foldNepAuthors,
  nepCutoff,
  nepRowStanding,
  signNepAuthorRow,
  verifyNepAuthorRow,
} from './account/nep-authors.ts';
export type { NepAuthor, NepAuthorFields, NepAuthorRow, NepCutoff } from './account/nep-authors.ts';
export {
  createLinkNonce,
  decodeLinkMessage,
  encodeLinkMessage,
  LINK_URI_PREFIX,
  linkCommitment,
  linkConfirmation,
  opensLinkCommitment,
} from './account/link.ts';
export type { LinkMessage } from './account/link.ts';
// What a linked install asks the account for, and the key-holding install's answer (ADR-34 §7, call
// C3; PLAN M54-5).
export {
  decideRequest,
  isRequestAnswer,
  REQUESTED_ACTS,
  signAccountRequest,
  verifyAccountRequest,
} from './account/requests.ts';
export type {
  AccountRequest,
  RequestAnswer,
  RequestDecision,
  RequestedAct,
  RequestFields,
  RequestRefusal,
} from './account/requests.ts';
// Where a pairing stands once its code was confirmed (PLAN M50-7): waiting, stands or ended.
export { pairingStanding } from './pairing-standing.ts';
export type { PairingStanding } from './pairing-standing.ts';
export { stableAge, stablePoint } from './group/stable-point.ts';
export type { Heard, StablePoint } from './group/stable-point.ts';
export { FrameError, framedChannel, MAX_FRAME_BYTES } from './group/framed.ts';
export { logDigest, logHeld, sendFrom } from './group/logs.ts';
export type { LogHeld } from './group/logs.ts';
export { KNOWN_QUIET_MS, knownFirst } from './group/known-first.ts';
export type { KnownAddresses } from './group/known-first.ts';

// Payload versions: the downgrade as a view (ADR-02 §4 as amended; PLAN M30-5).
export { downgradeView } from './versions.ts';

// A derived artifact's inputs, and the erasure lookup (ADR-27 §3, rule 2; PLAN M28-2).
export { inclusionProof, manifestRoot, verifyInclusion, wasInput } from './manifest.ts';
export type { ProofStep } from './manifest.ts';
export { openCohortKey, sealCohortKey, type SealedCohortKey } from './cohort-key.ts';
export {
  MAX_RELAY_OFFERS,
  offeredRelays,
  offeredRelayUrl,
  RELAY_OFFER_MAX_MS,
  relayOfferBytes,
  relayOfferProblem,
  signRelayOffer,
} from './relay-offer.ts';
export type { RelayOffer, RelayOfferProblem, SignedRelayOffer } from './relay-offer.ts';
