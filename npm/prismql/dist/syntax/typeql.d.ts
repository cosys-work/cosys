/**
 * Questions in TypeQL. This package does not read the language: `Typeql.parse` looks only at whether a text
 * could be one question that reads, and TypeDB's own parser reads it where it is answered, in the Rust crate
 * `cosys-penlog`. So there is one reader of TypeQL, and nothing here to keep in step with it.
 *
 * @module
 */
import type { Refusal } from '../engine.js';
import type { Scalar } from '../request.js';
import type { No } from './shape.js';
/** The values a question names in its `given`, by name. */
export type Given = Readonly<Record<string, Scalar>>;
/** A text that could be one question that reads, with a value for each name in its `given`. Only `parse` makes one. */
export declare class Typeql {
    #private;
    readonly text: string;
    readonly given: Given;
    private constructor();
    /**
     * Closed strings and brackets, a `;` after the last statement, a first word that begins a question, no clause that writes,
     * and values for just the names asked for. Anything else throws a `RequestError`.
     */
    static parse(text: string, given?: Given): Typeql;
    /** What is sent. */
    toJSON(): {
        readonly text: string;
        readonly given: Given;
    };
}
/**
 * Whatever reaches the Rust engine: a Tauri command, say. It gives back what `Facts::answer` gave, over `Facts::seen_by` for that
 * key. Who may see what is decided there, by the key that was proved there and never by one that a page sent.
 */
export interface AnswersTypeql {
    typeql(key: string, question: Typeql): Promise<unknown>;
}
/** One match: a value by each name without its `$`, and a record as its id. */
export type TypeqlRow = Readonly<Record<string, Scalar>>;
/** What a question in TypeQL gives: its matches, and how far they stand. */
export interface TypeqlAnswer {
    readonly kind: 'response';
    /** `settled`: no later record takes a row back. `as-held`: one could, as with `not`, `reduce`, `sort` and `limit`. */
    readonly standing: 'settled' | 'as-held';
    readonly value: readonly TypeqlRow[];
    /** Records that could not be opened there and may have mattered. */
    readonly without: readonly string[];
    /** Names in the question that nothing there goes by: not written yet, or misspelt. */
    readonly unseen: readonly string[];
}
/** What the engine gave, or a `RequestError` when it is not an answer at all. */
export declare function typeqlAnswer(json: unknown): TypeqlAnswer | Refusal;
/** Asks one question. Its text is written out in the program, and what changes goes in `given`. */
export type AsksTypeql = <const Q extends string>(text: Q & (string extends Q ? No<'this text is put together at run time; put its values in given, or use Typeql.parse'> : unknown), given?: Given) => Promise<TypeqlAnswer | Refusal>;
/** Asks in TypeQL, for one key. A text that is no question is refused before it is sent. */
export declare function typeqlOf(answers: AnswersTypeql, key: string): AsksTypeql;
