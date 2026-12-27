import type { PeerStream } from './transport.js';
/** The dial frame's length: kind, secret, key, nonce. */
export declare const DIAL_FRAME_BYTES: number;
/** Why an inviter refused a dial, as the refusal frame's byte. */
export declare const SESSION_REFUSALS: {
    /** The secret does not match this phone's invite, or there is no invite. */
    readonly no_invite: 1;
    /** The secret was spent by another joiner, so the pending pairing was cancelled (call R3). */
    readonly already_used: 2;
};
export type SessionRefusal = keyof typeof SESSION_REFUSALS;
/** What a joiner sends when it dials. */
export interface DialFrame {
    readonly secret: string;
    readonly joiner: string;
    readonly nonce: string;
}
/** What an inviter answers. */
export type AnswerFrame = {
    readonly kind: 'reveal';
    readonly nonce: string;
} | {
    readonly kind: 'refused';
    readonly reason: SessionRefusal;
};
export declare function encodeDialFrame(frame: DialFrame): Uint8Array;
export declare function decodeDialFrame(bytes: Uint8Array): DialFrame | null;
export declare function encodeAnswerFrame(frame: AnswerFrame): Uint8Array;
export declare function decodeAnswerFrame(bytes: Uint8Array): AnswerFrame | null;
/** Whether two secrets are equal, in time that does not depend on where they differ. */
export declare function secretsEqual(a: string, b: string): boolean;
/** What the joiner's dial came to. */
export type DialOutcome = AnswerFrame
/** The endpoint that answered is not the invite's: nothing was sent to it (M59-2). */
 | {
    readonly kind: 'wrong_endpoint';
}
/** The session broke or went quiet before an answer: the three messages are the fallback. */
 | {
    readonly kind: 'dropped';
};
/**
 * The joiner's half: checks that the endpoint iroh authenticated is the one the invite named, and
 * only then sends the dial frame, since the frame carries the secret; then reads the answer.
 * `stream.remoteKey` is the endpoint id the carrier authenticated.
 */
export declare function dialPairing(stream: PeerStream, invite: {
    readonly endpoint: string;
}, frame: DialFrame, timeoutMs?: number): Promise<DialOutcome>;
/**
 * The inviter's half, for one accepted session: reads one dial frame, asks `decide` (the held
 * invite's step, in `@tapp/core-sharing`), and sends its answer. A malformed or late frame gets no
 * answer and spends nothing. Resolves to the frame it read, or null.
 */
export declare function answerPairing(stream: PeerStream, decide: (frame: DialFrame) => Promise<AnswerFrame>, timeoutMs?: number): Promise<DialFrame | null>;
