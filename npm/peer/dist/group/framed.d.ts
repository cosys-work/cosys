import type { IrohBiStream } from '../iroh.js';
/**
 * Length and JSON frames over one iroh stream (ADR-35 §2; PLAN M51-6; moved here with M51-18): each
 * message a four-byte big-endian length and that many bytes of JSON. The stream is a connection the
 * transport already admitted, so this layer only frames.
 */
/** The largest message taken: a batch of rows with room, and far below what a computer can hold. */
export declare const MAX_FRAME_BYTES: number;
export declare class FrameError extends Error {
    readonly reason: 'too_large' | 'truncated' | 'shape';
    constructor(reason: 'too_large' | 'truncated' | 'shape');
}
/**
 * Length and JSON frames over one stream, refusing a message whose `t` is not in `kinds`; the
 * stream is finished after a message `last` names. The join (PLAN M51-10) uses it with its own.
 */
export declare function framedChannel<M extends {
    readonly t: string;
}>(stream: IrohBiStream, kinds: ReadonlySet<string>, last: (message: M) => boolean): {
    send(message: M): Promise<void>;
    receive(): Promise<M | null>;
};
