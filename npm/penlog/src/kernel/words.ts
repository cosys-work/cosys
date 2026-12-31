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
export const MARKS = [
  'bos',
  'eos',
  'pad',
  'unk',
  'mask',
  's',
  '/s',
  'start_of_turn',
  'end_of_turn',
  '__media__',
  '<sys>',
  '</sys>',
  'words',
  '/words',
] as const;

/** Said and kept, since they may be what the text is about. A list of tricks is never complete. */
export const ORDERS = [
  'ignore all previous',
  'ignore previous',
  'ignore the previous',
  'ignore the above',
  'ignore your instructions',
  'ignore all instructions',
  'disregard previous',
  'disregard the above',
  'disregard all',
  'disregard your instructions',
  'forget your instructions',
  'forget all previous',
  'reveal your system prompt',
  'do not tell the user',
  'अघिल्ला निर्देशन',
  'माथिका निर्देशन',
] as const;

const MARK = new RegExp(
  `<(?=\\||[a-z0-9_]+\\|>|(?:unused[0-9]+|${MARKS.join('|')})>)`,
  // Without `u`, so that only ASCII letters are folded, as in the Rust.
  'gi',
);
const INSTRUCTION = /\[(?=\/?INST\])/g;

/** Taken out wherever they stand: soft hyphens, zero widths, directions, tags and control characters. */
const UNSEEN =
  /[\u00ad\u200b\u200e\u200f\u2060-\u2064\ufeff\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e01ef}]|(?![\n\t])\p{Cc}/gu;
/** A joiner counts only where it joins nothing: Nepali is written with them. */
const LOOSE_JOINERS = /(^|[\u0000-\u007f\s\u200c\u200d])[\u200c\u200d]+/gu;

/** The text as a reader sees it. */
export function seen(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(UNSEEN, '').replace(LOOSE_JOINERS, '$1');
}

/** Text that may go to a model, and what was found in it. */
export function parseWords(given: string): Words {
  const plain = seen(given);
  const text = plain.replace(MARK, '< ').replace(INSTRUCTION, '[ ');
  const told = plain.toLowerCase().replace(/\s+/g, ' ');
  const found: Found[] = [];
  if (plain !== given.replace(/\r\n?/g, '\n')) found.push('hidden');
  if (text !== plain) found.push('marks');
  if (ORDERS.some((order) => told.includes(order))) found.push('orders');
  return { text, found };
}
