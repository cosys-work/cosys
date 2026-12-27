import { type AttachmentBody, type Message } from './messages.js';
/** The messages of one rendition's frame. */
export declare function renditionMessages(of: AttachmentBody, bytes: Uint8Array): Message[];
/** A rendition read from a frame: the file it stands for, and its own bytes, digest checked. */
export interface ReadRendition {
    readonly of: AttachmentBody;
    readonly bytes: Uint8Array;
}
/**
 * The renditions in a frame's messages, each with its bytes, in order. One whose bytes come to
 * the wrong size or digest is dropped; messages of any other type pass by untouched, so a caller
 * reads batches from the same frame as it always did.
 */
export declare function readRenditions(messages: AsyncIterable<Message>, others?: (message: Message) => Promise<void> | void): AsyncIterable<ReadRendition>;
