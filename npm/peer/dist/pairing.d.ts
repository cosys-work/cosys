/**
 * Pairing: the string two people exchange, and the code they read to each other (ADR-18 §4).
 *
 * ADR-16 §6's design stands — **the directory is never authoritative about a key**
 * (`directory.ts`), so a confirmation step is the only thing between a substituted record and a
 * silent impostor. §4 changes three things about it, and two of them are in this file.
 *
 * ## The long code is the specified path and the QR is an accelerator
 *
 * ADR-16 §6 wrote the QR as primary with the code as a second factor. In the field the two
 * devices are frequently not in one room — a daughter in Pokhara, a mother in Kathmandu — and
 * the string will be pasted into Viber or WhatsApp. That path is specified rather than
 * tolerated, so the string is built to survive a chat app: one line, no spaces, a URL scheme a
 * message client will make tappable, and a checksum so that a truncated paste fails loudly
 * instead of producing a key that is merely wrong.
 *
 * ## The confirmation is four emoji and six digits, from both keys and never from a name
 *
 * A name is attacker-supplied. A confirmation screen that reads out a name when one is set has
 * replaced a security property with a comfort, and an impostor types the mother's name. Names
 * are shown *beside* the derived code as context, never instead of it (§4.2), and nothing in
 * this file takes a name as input to the derivation.
 *
 * **Emoji rather than words** because the code has to work at variable literacy and in two
 * languages, and because a word list would put a 256-entry Nepali vocabulary on the 1.0
 * critical path — which ADR-16 §Consequences requires be settled by pilot users rather than
 * translated.
 *
 * **Digits alongside, for one specific reason:** emoji glyphs differ across Android versions
 * and fonts, two phones can render the same codepoint differently, and a pair seeing a *false*
 * mismatch is how people learn to proceed anyway. The digits are the arbiter when the pictures
 * disagree — and the emoji set ships as bundled vector assets rather than from the system font,
 * which reduces that case rather than relying on the digits to catch it.
 *
 * ## Between two people, the code commits before it reveals (2026-10-16)
 *
 * The code above is a hash of the two identity keys and nothing else, and that is not enough
 * when the chat carrying the strings is the attacker's. The review of PR #121 found it: someone
 * who can swap the key in each string chooses both keys, so they can generate keypairs offline
 * until the two codes the victims see agree. Six digits is about twenty bits, and knowing both
 * victims' keys in advance turns that into a birthday search of about a thousand keypairs.
 *
 * So two people pair in three messages (founder, 2026-10-16: *"Third paste"*; ADR-18 §4.5):
 *
 * 1. **The invite** carries the inviter's key and a commitment to a fresh random nonce.
 * 2. **The reply** carries the joiner's key and the joiner's own nonce.
 * 3. **The reveal** carries the inviter's nonce, sent only after the reply has arrived.
 *
 * The code is derived from both keys **and both nonces** (`pairingConfirmation`). Whoever sits
 * in the middle has to commit to a nonce towards the joiner before seeing the joiner's, and has
 * to send the inviter a nonce before seeing the inviter's, so neither of the two codes can be
 * steered towards the other. One attempt matches by chance one time in a million on the digits,
 * and an attempt is a pairing two people abandon, not a keypair on a laptop.
 *
 * `confirmationCode` stays for the clinic route (ADR-20 §3), where the clinic's key reaches the
 * phone inside a listing the operator signed, so the chat is not the channel the key arrives by.
 */
/** The scheme a chat app will linkify, and a QR can carry. One line, no spaces. */
export declare const PAIRING_URI_PREFIX = "tapp://pair/1/";
/** A pairing nonce. Sixteen bytes, so a commitment to one cannot be opened two ways. */
export declare const PAIRING_NONCE_BYTES = 16;
/** The longest name a pairing message may carry, in UTF-8 bytes after trimming. */
export declare const MAX_PAIRING_NAME_BYTES = 48;
/** The one-time secret an invite with a session carries, spent on first use (ADR-18 §4.6). */
export declare const PAIRING_SECRET_BYTES = 16;
/** How many network addresses, and how many relays, an invite with a session may name. */
export declare const MAX_SESSION_ADDRESSES = 4;
export declare const MAX_SESSION_RELAYS = 3;
/**
 * The sixty-four pictures, as ids rather than codepoints.
 *
 * **The id is the contract and the drawing is an asset** (§4 of ADR-18, "The peer install" —
 * the section on pairing and the confirmation code). Keeping the id as the contract is what
 * lets the drawing change without changing the protocol, and it is why this list is names.
 *
 * Sixty-four, so an index is six bits of a byte with no modulo bias, and four of them carry
 * twenty-four bits.
 *
 * ## How they are drawn, amended 2026-09-22 (founder call)
 *
 * This comment used to say the set ships as **bundled vector assets**, on the grounds that two
 * Android versions draw the same emoji codepoint differently and could produce a false
 * mismatch — and that a renderer which cannot find an asset must fail rather than fall back to
 * the system font. The drawings were never commissioned, so the confirmation screen could not
 * be built at all, which is a worse outcome than a cosmetic difference.
 *
 * **So the interim is system emoji, and the id stays the contract.** The app maps each id to a
 * codepoint in `src/features/pairing/glyphs.ts`; swapping to commissioned drawings later
 * changes that one map and nothing here. The original concern is real but small for this list:
 * every entry is a concrete everyday noun, and a Samsung apple and a Pixel apple are both
 * plainly an apple. What carries the security is the **six digits** beside the pictures; the
 * pictures carry the *usability*, which is that two people can confirm a code aloud without
 * sharing a written language.
 *
 * ## Seven names changed with it, and this is the moment it is free
 *
 * `bucket`, `feather`, `kettle`, `ladder`, `window` (Emoji 13.0) and `nest`, `wheel` (14.0)
 * have no codepoint an Android 10 or 11 handset can draw — they render as a tofu box, which is
 * worse than either problem above. They are replaced by `anchor`, `basket`, `broom`, `camera`,
 * `shell`, `train`, `turtle`, all Emoji 12.0 or earlier.
 *
 * **Changing this list changes which picture a given pair of keys produces**, so it is a
 * breaking change to pairing — and pairing has not shipped, so it costs nothing today and
 * could not be done at all after the first two people have paired.
 *
 * ## What is not in the list, and why
 *
 * Nothing clinical — no pill, no syringe, no drop of blood, no heart: this screen appears at
 * the moment somebody decides to share a medical record, and a picture that looks like a
 * symbol of the thing being shared invites a reading that is not there (ADR-09 "Look and
 * feel", §B — the stigma vocabulary and illustration rules). Nothing religious, national or
 * political — which is also why `flag` is the chequered one. No faces or hand gestures, whose
 * meanings are not stable across cultures. No two items hard to tell apart at the size a
 * confirmation screen draws them — one boat, one bird, one cat. And **no two names that sound
 * alike when read down a phone line**, which is how `corn` lost to `turtle` beside `carrot`.
 */
export declare const CONFIRMATION_EMOJI: readonly ["anchor", "apple", "balloon", "banana", "basket", "bell", "bicycle", "bird", "boat", "book", "bread", "bridge", "broom", "butterfly", "cactus", "camera", "candle", "carrot", "cat", "chair", "clock", "cloud", "cup", "door", "drum", "egg", "elephant", "envelope", "fish", "flag", "flower", "football", "fork", "glasses", "grapes", "guitar", "hammer", "hat", "house", "key", "kite", "lamp", "leaf", "lemon", "lock", "moon", "mountain", "mushroom", "onion", "pencil", "rainbow", "ring", "scissors", "shell", "shoe", "snowflake", "spoon", "star", "sun", "train", "tree", "turtle", "umbrella", "watch"];
/** One picture of a confirmation code, by its name in `CONFIRMATION_EMOJI`. */
export type ConfirmationEmoji = (typeof CONFIRMATION_EMOJI)[number];
/** How many pictures a pair compares. Four, with the digits, is §4's confirmation. */
export declare const CONFIRMATION_EMOJI_COUNT = 4;
/** How many digits sit beside them. Six, read aloud in two groups of three. */
export declare const CONFIRMATION_DIGITS = 6;
/** A pairing invite in its first format: the inviter's key and the name it gives itself. */
export interface PairingInvite {
    /** The inviting device's Ed25519 identity key, lowercase hex. */
    readonly peer: string;
    /**
     * What the inviter calls themselves. Self-asserted, shown as context, and **not** an input
     * to the confirmation code (§4.2, §4.3).
     */
    readonly name: string;
}
/**
 * The string that is scanned or pasted.
 *
 * Both paths land on the same confirmation screen, which is where the security is in either
 * case — so there is one format, and the QR is a way of typing it.
 */
export declare function encodePairingInvite(invite: PairingInvite): string;
/**
 * Reads a string somebody pasted.
 *
 * **Null rather than a throw, and null rather than a guess.** This is untrusted input that
 * arrived through a chat app, so it may be truncated by a line wrap, decorated by an
 * auto-linker, or simply the wrong thing entirely — and the caller's job is to say *that code
 * did not work, check it and try again*, which is one branch. The checksum is what turns a
 * paste that lost its last characters into a refusal instead of a wrong key: without it a
 * truncated string decodes to a shorter key and pairs the patient with nobody, which is a
 * failure they would discover days later as an empty screen.
 *
 * Whitespace is stripped first, because a string pasted out of a message often arrives with a
 * newline in the middle of it and a person who did nothing wrong should not be told they did.
 */
export declare function decodePairingInvite(input: string): PairingInvite | null;
/**
 * One of the messages two people exchange, or the single code a phone shows the clinic's desk.
 *
 * - `identity` is the first format: a key and a name. A desk from before M59-4 shows the clinic
 *   route's key-only code in it; `decodePairingInvite` reads it and an invite for the key and the
 *   name, and never a reply (fourth review of PR #643).
 * - `invite`, `reply` and `reveal` are the three steps of a pairing between two people, above; the
 *   reply is bound to its invite's commitment, and `old_reply` is an older app's, read to refuse.
 *
 * The nonce and the commitment are lowercase hex, like the key.
 */
export type PairingMessage = {
    readonly kind: 'identity';
    readonly peer: string;
    readonly name: string;
} | {
    readonly kind: 'invite';
    readonly peer: string;
    readonly name: string;
    readonly commitment: string;
} | {
    readonly kind: 'reply';
    readonly peer: string;
    readonly nonce: string;
    /** The commitment of the invite this reply answers (kind 7). */
    readonly commitment: string;
} | {
    readonly kind: 'reveal';
    readonly nonce: string;
}
/** An older app's reply (kind 3), bound to no invite: decoded only to be refused. */
 | {
    readonly kind: 'old_reply';
    readonly peer: string;
} | SessionInvite;
/**
 * The invite with a session (ADR-18 §4.6; PLAN M59-2): what §4.5's invite carries (the inviter's
 * key, its name, the commitment), and beside it where the joiner dials: the inviter's endpoint id,
 * the one-time secret, and the addresses and relays it can be reached at.
 *
 * **Addresses only in a QR shown in the room** (call R4, 2026-11-27): a pasted invite can be
 * forwarded, and a phone's addresses say where she is, so a pasted one names relays only. The
 * format carries either; `@tapp/core-sharing` builds each carrier's. A relay here is a hint: the
 * joiner dials only the relays its own build allows (AGENTS.md rule 2), never one an invite names.
 */
export interface SessionInvite {
    readonly kind: 'session_invite';
    readonly peer: string;
    readonly name: string;
    readonly commitment: string;
    /** The inviter's iroh endpoint id, lowercase hex; iroh authenticates it when the joiner dials. */
    readonly endpoint: string;
    /** The one-time secret, lowercase hex; the inviter admits one session with it. */
    readonly secret: string;
    /** `ip:port` on the inviter's network, in a QR only. */
    readonly addresses: readonly string[];
    /** Relay URLs, in ADR-38 §5's order. */
    readonly relays: readonly string[];
}
/**
 * Encodes a pairing message as `PAIRING_URI_PREFIX`, base64url, with a 4-byte checksum. Throws
 * `TypeError` for a key, nonce or commitment that is not lowercase hex of its length, and
 * `RangeError` for a name longer than `MAX_PAIRING_NAME_BYTES`.
 */
export declare function encodePairingMessage(message: Exclude<PairingMessage, {
    kind: 'old_reply';
}>): string;
/**
 * Reads a string somebody pasted or scanned, of any kind, or null.
 *
 * Null rather than a throw and rather than a guess, for the reasons `decodePairingInvite` gives:
 * a paste may be truncated, decorated or the wrong thing, and the caller says *that code did not
 * work* in one branch. Whitespace is stripped first, because a string pasted out of a message
 * often arrives with a newline in the middle of it.
 */
export declare function decodePairingMessage(input: string): PairingMessage | null;
/** A fresh one-time secret for an invite with a session, from the app's CSPRNG, as hex. */
export declare function createPairingSecret(): string;
/** A fresh pairing nonce, from the app's CSPRNG (`deps.ts`), as hex. One per pairing, never reused. */
export declare function createPairingNonce(): string;
/** What the invite carries: a commitment to the inviter's nonce, bound to the inviter's key. */
export declare function pairingCommitment(inviter: Uint8Array | string, nonce: string): string;
/** Whether a revealed nonce opens the commitment an invite carried. The joiner's check. */
export declare function opensCommitment(inviter: Uint8Array | string, commitment: string, nonce: string): boolean;
/**
 * The code two people compare, from both keys and both nonces (see the top of this file).
 *
 * **Ordered by role rather than sorted.** Both phones know which of them invited, because the
 * inviter is the one whose string carried a commitment, so the derivation can name the roles and
 * needs no sorting to agree. The inviter computes this once the reply arrives; the joiner once
 * the reveal does, and only after `opensCommitment` said yes.
 */
export declare function pairingConfirmation(input: {
    readonly inviter: Uint8Array | string;
    readonly joiner: Uint8Array | string;
    readonly inviterNonce: string;
    readonly joinerNonce: string;
}): ConfirmationCode;
/** What two phones show each other to confirm a pairing: pictures and digits. */
export interface ConfirmationCode {
    /** `CONFIRMATION_EMOJI_COUNT` pictures, in order. */
    readonly emoji: readonly ConfirmationEmoji[];
    /** Six digits, zero-padded, as a string — `'048213'` is not 48 213. */
    readonly digits: string;
}
/**
 * The code both phones show, from both identity keys and from nothing else.
 *
 * **The clinic route's code since 2026-10-16**, where the clinic's key arrives signed by
 * the operator. Two people pair through `pairingConfirmation`, which adds the two nonces; a code
 * from the keys alone can be ground offline by whoever carries the strings (top of this file).
 *
 * **Symmetric by sorting.** Each side knows the pair of keys but not which of them is "first":
 * the inviter and the joiner run the same function and must get the same answer, so the two
 * keys are ordered by their bytes before hashing rather than by who dialled. A derivation that
 * depended on the role would show two different codes to two people looking at each other, and
 * they would conclude the pairing had failed.
 *
 * **Stable across attempts**, because the inputs are long-term keys. Re-pairing the same two
 * devices shows the same pictures, which is a small, real benefit: a pair who got interrupted
 * do not have to wonder whether the code changing means something.
 *
 * It refuses two identical keys. A device pairing with itself is a bug rather than a
 * relationship, and a confirmation screen is the wrong place to find out.
 */
export declare function confirmationCode(a: Uint8Array | string, b: Uint8Array | string): ConfirmationCode;
/** Four pictures and six digits from a digest: the shared step of every confirmation code. */
export declare function codeFrom(digest: Uint8Array): ConfirmationCode;
