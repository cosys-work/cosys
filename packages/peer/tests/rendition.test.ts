import { describe, expect, it } from 'vitest';

import { MESSAGE_TYPE, type AttachmentBody, type Message } from '../src/messages.ts';
import { readRenditions, renditionMessages } from '../src/rendition.ts';
import { identityFromSeed } from '../src/identity.ts';
import { addressOf, openFromMailbox, sealForMailbox } from '../src/mailbox.ts';
import { concatBytes } from '../src/deps.ts';

/** A rendition's frame (PLAN M26-4): written, read back, and anything wrong with it dropped. */
const OF: AttachmentBody = {
  id: '01K5RJ4Z9P8Q7M6N5T4V3W2XA1',
  entryId: '01K5RJ4Z9P8Q7M6N5T4V3W2X01',
  mime: 'image/jpeg',
  sha256: 'a'.repeat(64),
  byteSize: 2_400_000,
  createdAt: '2026-10-30T09:00:00.000+05:45',
};
const PREVIEW = Uint8Array.from({ length: 50_000 }, (_, i) => i & 0xff);

async function* iterate(messages: readonly Message[]): AsyncIterable<Message> {
  yield* messages;
}

async function read(messages: readonly Message[]) {
  const out = [];
  for await (const one of readRenditions(iterate(messages))) out.push(one);
  return out;
}

describe('a rendition frame', () => {
  it('carries the bytes and the file they stand for, through the wire and back', async () => {
    const messages = renditionMessages(OF, PREVIEW);
    expect(messages[0]!.type).toBe(MESSAGE_TYPE.rendition);
    const sender = identityFromSeed('sender', new Uint8Array(32).fill(1));
    const receiver = identityFromSeed('receiver', new Uint8Array(32).fill(2));
    const blob: Uint8Array[] = [];
    for await (const part of sealForMailbox(sender, addressOf(receiver), iterate(messages), 'rendition-1'))
      blob.push(part);
    const frame = concatBytes(blob);
    // Inside the mailbox's cap with room to spare (96 KiB a deposit).
    expect(frame.length).toBeLessThan(96 * 1024);
    const opened = await openFromMailbox(
      receiver,
      (async function* () {
        yield frame;
      })(),
    );
    const decoded: Message[] = [];
    for await (const message of opened.messages) decoded.push(message);
    const [one] = await read(decoded);
    expect(one?.of).toEqual(OF);
    expect(one?.bytes).toEqual(PREVIEW);
  });

  it('drops one whose bytes are short, long or not what they claim', async () => {
    const messages = renditionMessages(OF, PREVIEW);
    expect(await read(messages.slice(0, -2))).toEqual([]);
    const flipped = messages.map((message) =>
      message.type === MESSAGE_TYPE.chunk ? { ...message, bytes: message.bytes.map((byte) => byte ^ 1) } : message,
    );
    expect(await read(flipped)).toEqual([]);
    const extra = [...messages.slice(0, -1), { type: MESSAGE_TYPE.chunk, bytes: new Uint8Array(1) }, messages.at(-1)!] as Message[];
    expect(await read(extra)).toEqual([]);
  });

  it('refuses one past 70 KB at the wire', () => {
    expect(() => renditionMessages(OF, new Uint8Array(70 * 1024 + 1))).toThrow();
  });

  it('passes every other message by', async () => {
    const seen: number[] = [];
    const messages: Message[] = [
      { type: MESSAGE_TYPE.batch, body: { deviceId: 'd', after: null, rows: [] } },
      ...renditionMessages(OF, PREVIEW),
    ];
    for await (const one of readRenditions(iterate(messages), (message) => void seen.push(message.type))) void one;
    expect(seen).toEqual([MESSAGE_TYPE.batch, MESSAGE_TYPE.done]);
  });
});
