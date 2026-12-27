import { bytesToHex, sha256 } from './deps.ts';
import {
  MESSAGE_TYPE,
  renditionBodySchema,
  type AttachmentBody,
  type Message,
  type RenditionBody,
} from './messages.ts';

/**
 * **A rendition's mailbox frame** (ADR-15 §5 as amended 2026-10-30; PLAN M26-4): one `rendition`
 * message naming the full file it stands in for, its bytes in `chunk` messages, and `done`. The
 * frame is its own deposit beside the row's, so the row's never waits on it and a receiver on a
 * build that cannot read it loses only the preview.
 *
 * Whether the bytes are a rendition at all (640 px, JPEG, under 70 KB, no metadata) is
 * `@cosys/record/rendition`'s `renditionProblems`, asked by the app on both sides; here is the
 * frame's shape and its digest.
 *
 * @module
 */

/** The bytes per `chunk` message of a rendition frame. */
const CHUNK = 32 * 1024;

/** The messages of one rendition's frame. */
export function renditionMessages(of: AttachmentBody, bytes: Uint8Array): Message[] {
  const body: RenditionBody = renditionBodySchema.parse({
    of,
    byteSize: bytes.length,
    sha256: bytesToHex(sha256(bytes)),
  });
  const messages: Message[] = [{ type: MESSAGE_TYPE.rendition, body }];
  for (let at = 0; at < bytes.length; at += CHUNK)
    messages.push({ type: MESSAGE_TYPE.chunk, bytes: bytes.subarray(at, at + CHUNK) });
  messages.push({ type: MESSAGE_TYPE.done });
  return messages;
}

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
export async function* readRenditions(
  messages: AsyncIterable<Message>,
  others?: (message: Message) => Promise<void> | void,
): AsyncIterable<ReadRendition> {
  let current: { body: RenditionBody; parts: Uint8Array[]; length: number } | null = null;
  const finish = (): ReadRendition | null => {
    if (current === null) return null;
    const { body, parts, length } = current;
    current = null;
    if (length !== body.byteSize) return null;
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    return bytesToHex(sha256(bytes)) === body.sha256 ? { of: body.of, bytes } : null;
  };
  for await (const message of messages) {
    if (message.type === MESSAGE_TYPE.chunk && current !== null) {
      current.length += message.bytes.length;
      // A frame claiming more than it said is dropped, not buffered.
      if (current.length > current.body.byteSize) current = null;
      else current.parts.push(message.bytes);
      continue;
    }
    const done = finish();
    if (done !== null) yield done;
    if (message.type === MESSAGE_TYPE.rendition) {
      current = { body: message.body, parts: [], length: 0 };
      continue;
    }
    await others?.(message);
  }
  const last = finish();
  if (last !== null) yield last;
}
