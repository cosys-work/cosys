/**
 * The texts a payment request passes by hand (ADR-28 §3, calls 19 and 21): a person copies one
 * from her app and pastes it into another's, the way the pairing codes travel, by a message app, a
 * QR or a call. Shared by every app that asks, co-signs or pays, SOMA's personas and a business's
 * own desk app alike, so a text from one reads in the other. Each kind has its own prefix, so a
 * quote is never read as a request:
 *
 * - `quote`: a business's terms (`payQuoteSchema`), which a customer asks to have paid.
 * - `ask`: her request as she signed it, which only the business co-signs.
 * - `signed`: `{ request, listing }`, the request the business co-signed, back to her, with the
 *   business's signed directory listing beside it (ADR-28 §3 as amended 2026-11-06, PLAN M31-7).
 * - `card`: `{ request, listing }`, for the person who pays, whose app checks the payee against the
 *   listing and offers the listing's rails.
 *
 * The body is JSON in URL-safe base64. Nothing here signs or checks a signature.
 *
 * @module
 */
export declare const PAY_TEXT_KINDS: readonly ["quote", "ask", "signed", "card"];
/** One of `PAY_TEXT_KINDS`. */
export type PayTextKind = (typeof PAY_TEXT_KINDS)[number];
/** The text a person copies. */
export declare function encodePayText(kind: PayTextKind, value: unknown): string;
/** The value a pasted text carries, if it is of this kind; null for anything else. */
export declare function decodePayText<T = unknown>(kind: PayTextKind, input: string): T | null;
