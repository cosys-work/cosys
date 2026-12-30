/**
 * Questions in TypeQL. This package does not read the language: `Typeql.parse` looks only at whether a text
 * could be one question that reads, and TypeDB's own parser reads it where it is answered, in the Rust crate
 * `cosys-penlog`. So there is one reader of TypeQL, and nothing here to keep in step with it.
 *
 * @module
 */

import type { Refusal } from '../engine.ts';
import { fail, list, object, RequestError } from '../guard.ts';
import type { Scalar } from '../request.ts';
import type { No } from './shape.ts';

/** The values a question names in its `given`, by name. */
export type Given = Readonly<Record<string, Scalar>>;

const WRITES = ['insert', 'put', 'update', 'delete', 'define', 'undefine', 'redefine'];
const STARTS = ['with', 'given', 'match'];
const CLOSES: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };
/** Space, a string with the quote that closes it (empty when none does), a word, or any one character. */
const PIECE = /(?:\s|#[^\n]*)+|"(?:[^"\\]|\\[^])*("?)|\$?[\p{L}\p{N}_][\p{L}\p{N}\p{M}_-]*|[^]/gu;

/** A text that could be one question that reads, with a value for each name in its `given`. Only `parse` makes one. */
export class Typeql {
  /** Keeps an object that merely looks like one from being taken for one. */
  readonly #parsed = true;
  private constructor(
    readonly text: string,
    readonly given: Given,
  ) {}

  /**
   * Closed strings and brackets, a `;` after the last statement, a first word that begins a question, no clause that writes,
   * and values for just the names asked for. Anything else throws a `RequestError`.
   */
  static parse(text: string, given: Given = {}): Typeql {
    if (typeof text !== 'string') return fail('text', 'is no text');
    const values = Object.entries(object('given', given)).map(([name, x]): [string, Scalar] =>
      typeof x === 'string' || typeof x === 'boolean' || Number.isFinite(x)
        ? [name, x as Scalar]
        : fail(`given.${name}`, 'is no text, finite number or boolean'),
    );
    const open: string[] = [];
    const asked = new Set<string>();
    let [clause, last] = ['', ';'];
    for (const [w, closing] of text.matchAll(PIECE)) {
      if (/^[\s#]/.test(w)) continue;
      if (open.length === 0 && last === ';') {
        if (clause === '' && !STARTS.includes(w))
          fail('text', `a question starts with match, and this with ${w}`);
        if (WRITES.includes(w)) fail('text', `${w} writes, and a question only reads`);
        clause = w;
      }
      if (closing === '') fail('text', 'a string is not closed');
      const close = CLOSES[w];
      if (close !== undefined) open.push(close);
      else if (w === ')' || w === ']' || w === '}') {
        const wanted = open.pop();
        if (w !== wanted) fail('text', `${w} stands where ${wanted ?? 'nothing is open'}`);
      } else if (clause === 'given' && w.startsWith('$')) asked.add(w.slice(1));
      last = w;
    }
    if (clause === '') fail('text', 'asks nothing');
    if (open.length > 0) fail('text', `${open.at(-1)} is wanted at the end`);
    if (last !== ';') fail('text', '; is wanted at the end');
    for (const name of asked)
      if (!Object.hasOwn(given, name)) fail('given', `$${name} has no value`);
    for (const [name] of values)
      if (!asked.has(name)) fail('given', `the question does not ask for $${name}`);
    return new Typeql(text, Object.fromEntries(values));
  }

  /** What is sent. */
  toJSON(): { readonly text: string; readonly given: Given } {
    return this.#parsed && { text: this.text, given: this.given };
  }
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

const scalar = (path: string, x: unknown): Scalar =>
  typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean'
    ? x
    : fail(path, 'is no value');
const texts = (path: string, x: unknown): string[] =>
  list(path, x).map((y, i) => (typeof y === 'string' ? y : fail(`${path}[${i}]`, 'is no text')));

/** What the engine gave, or a `RequestError` when it is not an answer at all. */
export function typeqlAnswer(json: unknown): TypeqlAnswer | Refusal {
  const x = object('answer', json);
  if (typeof x['refused'] === 'string')
    return { kind: 'refusal', code: 'bad-request', reason: x['refused'] };
  const vars = texts('answer.vars', x['vars']);
  if (typeof x['settled'] !== 'boolean') return fail('answer.settled', 'is no boolean');
  return {
    kind: 'response',
    standing: x['settled'] ? 'settled' : 'as-held',
    value: list('answer.rows', x['rows']).map((row, i) => {
      const path = `answer.rows[${i}]`;
      const cells = list(path, row);
      if (cells.length !== vars.length) return fail(path, `is not ${vars.length} long`);
      return Object.fromEntries(vars.map((name, at) => [name, scalar(path, cells[at])]));
    }),
    without: texts('answer.without', x['without']),
    unseen: texts('answer.unseen', x['unseen']),
  };
}

/** Asks one question. Its text is written out in the program, and what changes goes in `given`. */
export type AsksTypeql = <const Q extends string>(
  text: Q &
    (string extends Q
      ? No<'this text is put together at run time; put its values in given, or use Typeql.parse'>
      : unknown),
  given?: Given,
) => Promise<TypeqlAnswer | Refusal>;

/** Asks in TypeQL, for one key. A text that is no question is refused before it is sent. */
export function typeqlOf(answers: AnswersTypeql, key: string): AsksTypeql {
  return async (text, given = {}) => {
    let question: Typeql;
    try {
      question = Typeql.parse(text, given);
    } catch (e) {
      if (e instanceof RequestError)
        return { kind: 'refusal', code: 'bad-request', reason: e.message };
      throw e;
    }
    return typeqlAnswer(await answers.typeql(key, question));
  };
}
