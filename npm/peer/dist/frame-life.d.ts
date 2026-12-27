/**
 * **How long a frame waits in a mailbox: one twelfth of a Julian year, 30.4375 days** (founder,
 * 2026-10-20; ADR-15 §3).
 *
 * The server's design document holds the same number as `FRAME_WINDOW_MS`
 * (`server/mailbox-design-doc.mjs`), which a test holds equal to this. Every window that says it
 * matches the frame life is derived from this constant rather than written as 30 beside it
 * (founder, 2026-10-24): the deposit-answer window here, and the holder's defaults on the server.
 */
export declare const FRAME_LIFE_DAYS: number;
