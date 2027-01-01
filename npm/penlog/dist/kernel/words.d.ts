/**
 * **What a person typed, pasted or said is words to a model, never its marks.** A runtime reads the whole prompt with its
 * special tokens on, so `<turn|>` in a pasted note would end the person's turn and let the words after it speak as the model.
 * A kind that is `agentic` has its text put through this at the door.
 *
 * `vectors/words-v1.json` holds the cases, and the two lists below, for every language that has this rule.
 *
 * @module
 */
/** What was found: characters nobody can see, a model's own marks, or orders to a model. */
export type Found = 'hidden' | 'marks' | 'orders';
export interface Words {
    readonly text: string;
    readonly found: readonly Found[];
}
/**
 * Names that stand between `<` and `>` in the templates of the models in use, llama.rn's mark for a
 * photo or recording, and the marks an app puts round the words. The shapes `<|name…` and `<name|>`
 * and the numbered `<unused12>` are found without a list.
 */
export declare const MARKS: readonly ["bos", "eos", "pad", "unk", "mask", "s", "/s", "start_of_turn", "end_of_turn", "__media__", "<sys>", "</sys>", "words", "/words"];
/** Said and kept, since they may be what the text is about. A list of tricks is never complete. */
export declare const ORDERS: readonly ["ignore all previous", "ignore previous", "ignore the previous", "ignore the above", "ignore your instructions", "ignore all instructions", "disregard previous", "disregard the above", "disregard all", "disregard your instructions", "forget your instructions", "forget all previous", "reveal your system prompt", "do not tell the user", "अघिल्ला निर्देशन", "माथिका निर्देशन"];
/** The text as a reader sees it. */
export declare function seen(text: string): string;
/** Text that may go to a model, and what was found in it. */
export declare function parseWords(given: string): Words;
