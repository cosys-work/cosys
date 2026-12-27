import { type DeviceIdentity } from './identity.js';
/**
 * A desk's lasting nep key (ADR-35 §4, call D1; PLAN M61-5a): the author of its rows on nep.work
 * topics, one per computer. Like `irohDeskSeed`, it is derived from the clinic key under a label
 * holding the desk's device id, so nothing new is backed up, every restart signs as the same
 * author, and retiring the desk's roster row retires its key. *Rejected (D1):* a fresh key per
 * desk, kept as the clinic key is, one more secret per computer for no gain the roster does not
 * already give.
 */
export declare const NEP_DESK_LABEL = "nep/v1/desk";
/** The desk's nep author seed, an Ed25519 secret key, under `nep/v1/desk/<device id>`. */
export declare function nepDeskSeed(identity: DeviceIdentity): Uint8Array;
/** The author a desk's rows name on nep.work topics (`nepDeskSeed`), in lowercase hex. */
export declare function nepDeskAuthor(identity: DeviceIdentity): string;
/**
 * A phone's nep key (PLAN M61-9; ADR-15 §10 as amended 2026-12-18): the author of her rows on
 * nep.work topics from this install, derived from the account's identity under a label holding the
 * device id, as `nepDeskSeed` is for a desk and for the same reasons (ADR-35 §4, call D1): nothing
 * new to back up, the same author on every restart, and one log per device of hers.
 */
export declare const NEP_PHONE_LABEL = "nep/v1/phone";
/** The phone's nep author seed, an Ed25519 secret key, under `nep/v1/phone/<device id>`. */
export declare function nepPhoneSeed(identity: DeviceIdentity): Uint8Array;
/** The author a phone's rows name on nep.work topics (`nepPhoneSeed`), in lowercase hex. */
export declare function nepPhoneAuthor(identity: DeviceIdentity): string;
/**
 * **The record topic one share travels on** (ADR-37 §12 T2; PLAN M61-10): a topic per grant,
 * carrying exactly what that grant lets through, named from a secret only its two parties hold.
 * HKDF over the X25519 agreement of their identity keys (the map ADR-24 §2 uses for the family
 * key), salted with `nep/v1/share`, with the grant's row id as its info, so both phones derive
 * the same id alone, an onlooker who knows both public keys cannot name it or link her topics, and
 * a new grant (a narrower scope, or a share ended and given again) is a new topic.
 *
 * Returns the topic's 32-byte id in lowercase hex, as `NepPhone.join_id` takes it.
 */
export declare const NEP_SHARE_SALT = "nep/v1/share";
export declare function nepShareTopic(identity: Pick<DeviceIdentity, 'secretKey'>, peerKey: string, grantId: string): string;
