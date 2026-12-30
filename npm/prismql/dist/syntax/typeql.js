/**
 * Questions in TypeQL. This package does not read the language: `Typeql.parse` looks only at whether a text
 * could be one question that reads, and TypeDB's own parser reads it where it is answered, in the Rust crate
 * `cosys-penlog`. So there is one reader of TypeQL, and nothing here to keep in step with it.
 *
 * @module
 */
import { fail, list, object, RequestError } from '../guard.js';
const WRITES = ['insert', 'put', 'update', 'delete', 'define', 'undefine', 'redefine'];
const STARTS = ['with', 'given', 'match'];
const CLOSES = { '(': ')', '[': ']', '{': '}' };
/** Space, a string with the quote that closes it (empty when none does), a word, or any one character. */
const PIECE = /(?:\s|#[^\n]*)+|"(?:[^"\\]|\\[^])*("?)|\$?[\p{L}\p{N}_][\p{L}\p{N}\p{M}_-]*|[^]/gu;
/** A text that could be one question that reads, with a value for each name in its `given`. Only `parse` makes one. */
export class Typeql {
    text;
    given;
    /** Keeps an object that merely looks like one from being taken for one. */
    #parsed = true;
    constructor(text, given) {
        this.text = text;
        this.given = given;
    }
    /**
     * Closed strings and brackets, a `;` after the last statement, a first word that begins a question, no clause that writes,
     * and values for just the names asked for. Anything else throws a `RequestError`.
     */
    static parse(text, given = {}) {
        if (typeof text !== 'string')
            return fail('text', 'is no text');
        const values = Object.entries(object('given', given)).map(([name, x]) => typeof x === 'string' || typeof x === 'boolean' || Number.isFinite(x)
            ? [name, x]
            : fail(`given.${name}`, 'is no text, finite number or boolean'));
        const open = [];
        const asked = new Set();
        let [clause, last] = ['', ';'];
        for (const [w, closing] of text.matchAll(PIECE)) {
            if (/^[\s#]/.test(w))
                continue;
            if (open.length === 0 && last === ';') {
                if (clause === '' && !STARTS.includes(w))
                    fail('text', `a question starts with match, and this with ${w}`);
                if (WRITES.includes(w))
                    fail('text', `${w} writes, and a question only reads`);
                clause = w;
            }
            if (closing === '')
                fail('text', 'a string is not closed');
            const close = CLOSES[w];
            if (close !== undefined)
                open.push(close);
            else if (w === ')' || w === ']' || w === '}') {
                const wanted = open.pop();
                if (w !== wanted)
                    fail('text', `${w} stands where ${wanted ?? 'nothing is open'}`);
            }
            else if (clause === 'given' && w.startsWith('$'))
                asked.add(w.slice(1));
            last = w;
        }
        if (clause === '')
            fail('text', 'asks nothing');
        if (open.length > 0)
            fail('text', `${open.at(-1)} is wanted at the end`);
        if (last !== ';')
            fail('text', '; is wanted at the end');
        for (const name of asked)
            if (!Object.hasOwn(given, name))
                fail('given', `$${name} has no value`);
        for (const [name] of values)
            if (!asked.has(name))
                fail('given', `the question does not ask for $${name}`);
        return new Typeql(text, Object.fromEntries(values));
    }
    /** What is sent. */
    toJSON() {
        return this.#parsed && { text: this.text, given: this.given };
    }
}
const scalar = (path, x) => typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean'
    ? x
    : fail(path, 'is no value');
const texts = (path, x) => list(path, x).map((y, i) => (typeof y === 'string' ? y : fail(`${path}[${i}]`, 'is no text')));
/** What the engine gave, or a `RequestError` when it is not an answer at all. */
export function typeqlAnswer(json) {
    const x = object('answer', json);
    if (typeof x['refused'] === 'string')
        return { kind: 'refusal', code: 'bad-request', reason: x['refused'] };
    const vars = texts('answer.vars', x['vars']);
    if (typeof x['settled'] !== 'boolean')
        return fail('answer.settled', 'is no boolean');
    return {
        kind: 'response',
        standing: x['settled'] ? 'settled' : 'as-held',
        value: list('answer.rows', x['rows']).map((row, i) => {
            const path = `answer.rows[${i}]`;
            const cells = list(path, row);
            if (cells.length !== vars.length)
                return fail(path, `is not ${vars.length} long`);
            return Object.fromEntries(vars.map((name, at) => [name, scalar(path, cells[at])]));
        }),
        without: texts('answer.without', x['without']),
        unseen: texts('answer.unseen', x['unseen']),
    };
}
/** Asks in TypeQL, for one key. A text that is no question is refused before it is sent. */
export function typeqlOf(answers, key) {
    return async (text, given = {}) => {
        let question;
        try {
            question = Typeql.parse(text, given);
        }
        catch (e) {
            if (e instanceof RequestError)
                return { kind: 'refusal', code: 'bad-request', reason: e.message };
            throw e;
        }
        return typeqlAnswer(await answers.typeql(key, question));
    };
}
