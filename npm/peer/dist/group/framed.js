/**
 * Length and JSON frames over one iroh stream (ADR-35 §2; PLAN M51-6; moved here with M51-18): each
 * message a four-byte big-endian length and that many bytes of JSON. The stream is a connection the
 * transport already admitted, so this layer only frames.
 */
/** The largest message taken: a batch of rows with room, and far below what a computer can hold. */
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const READ_BYTES = 64 * 1024;
export class FrameError extends Error {
    reason;
    constructor(reason) {
        super(`frame: ${reason}`);
        this.reason = reason;
        this.name = 'FrameError';
    }
}
/**
 * Length and JSON frames over one stream, refusing a message whose `t` is not in `kinds`; the
 * stream is finished after a message `last` names. The join (PLAN M51-10) uses it with its own.
 */
export function framedChannel(stream, kinds, last) {
    let buffer = new Uint8Array(0);
    let ended = false;
    const append = (bytes) => {
        const joined = new Uint8Array(buffer.length + bytes.length);
        joined.set(buffer);
        joined.set(bytes, buffer.length);
        buffer = joined;
    };
    /** At least `count` bytes buffered, or false once the stream ended first. */
    const fill = async (count) => {
        while (buffer.length < count) {
            if (ended)
                return false;
            const chunk = await stream.receive(READ_BYTES);
            if (chunk === undefined)
                ended = true;
            else
                append(new Uint8Array(chunk));
        }
        return true;
    };
    return {
        async send(message) {
            const body = new TextEncoder().encode(JSON.stringify(message));
            if (body.length > MAX_FRAME_BYTES)
                throw new FrameError('too_large');
            const frame = new Uint8Array(4 + body.length);
            new DataView(frame.buffer).setUint32(0, body.length);
            frame.set(body, 4);
            await stream.send(frame.buffer);
            // Nothing follows the last message on this side.
            if (last(message))
                await stream.finish();
        },
        async receive() {
            if (!(await fill(4))) {
                if (buffer.length === 0)
                    return null;
                throw new FrameError('truncated');
            }
            const length = new DataView(buffer.buffer, buffer.byteOffset, 4).getUint32(0);
            if (length > MAX_FRAME_BYTES)
                throw new FrameError('too_large');
            if (!(await fill(4 + length)))
                throw new FrameError('truncated');
            const body = buffer.slice(4, 4 + length);
            buffer = buffer.slice(4 + length);
            let message;
            try {
                message = JSON.parse(new TextDecoder().decode(body));
            }
            catch {
                throw new FrameError('shape');
            }
            if (typeof message !== 'object' || message === null || !kinds.has(message.t))
                throw new FrameError('shape');
            return message;
        },
    };
}
