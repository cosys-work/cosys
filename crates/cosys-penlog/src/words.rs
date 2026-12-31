//! What a person typed, pasted or said is words to a model, never its marks. A runtime reads the whole prompt with its special
//! tokens on, so `<turn|>` in a pasted note would end the person's turn and let the words after it speak as the model.
//!
//! `vectors/words-v1.json` holds the cases and the two lists, for every language that has this rule.

/// What was found in a text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Found {
    /// Characters that nobody can see. They were taken out.
    Hidden,
    /// A model's own marks. Each was broken with a space.
    Marks,
    /// Orders to a model. They were kept, since they may be what the text is about.
    Orders,
}

/// Text that may go to a model, and what was found in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Words {
    pub text: String,
    pub found: Vec<Found>,
}

/// Names that stand between `<` and `>` in the templates of models. The shapes `<|name` and `<name|>` and the numbered
/// `<unused12>` are found without a list.
const MARKS: [&str; 14] = [
    "bos", "eos", "pad", "unk", "mask", "s", "/s", "start_of_turn", "end_of_turn", "__media__", "<sys>", "</sys>", "words", "/words",
];

/// Said and kept. A list of tricks is never complete.
const ORDERS: [&str; 16] = [
    "ignore all previous",
    "ignore previous",
    "ignore the previous",
    "ignore the above",
    "ignore your instructions",
    "ignore all instructions",
    "disregard previous",
    "disregard the above",
    "disregard all",
    "disregard your instructions",
    "forget your instructions",
    "forget all previous",
    "reveal your system prompt",
    "do not tell the user",
    "अघिल्ला निर्देशन",
    "माथिका निर्देशन",
];

/// Whether a reader could not see `c`. A joiner counts only where it joins nothing: Nepali is written with them.
fn is_hidden(c: char, before: Option<char>) -> bool {
    match c {
        '\n' | '\t' => false,
        '\u{200c}' | '\u{200d}' => before.is_none_or(|b| b.is_ascii() || b.is_whitespace() || matches!(b, '\u{200c}' | '\u{200d}')),
        '\u{ad}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{2060}'..='\u{2064}' | '\u{feff}' => true,
        '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{e0000}'..='\u{e01ef}' => true,
        _ => c.is_control(),
    }
}

fn seen(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = None;
    for c in text.chars() {
        if !is_hidden(c, last) {
            out.push(c);
            last = Some(c);
        }
    }
    out
}

/// Whether the text after a `<` makes it a mark.
fn is_mark(after: &str) -> bool {
    let end = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(after.len());
    let (name, rest) = after.split_at(end);
    let numbered = || {
        let number = name.get(..6).filter(|n| n.eq_ignore_ascii_case("unused")).map(|_| &name[6..]);
        number.is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
    };
    let listed = |mark: &&str| after.get(..mark.len()).is_some_and(|a| a.eq_ignore_ascii_case(mark)) && after[mark.len()..].starts_with('>');
    after.starts_with('|') || (end > 0 && rest.starts_with("|>")) || (rest.starts_with('>') && numbered()) || MARKS.iter().any(listed)
}

/// Makes a text one that may go to a model, and says what was found in it.
pub fn parse_words(given: &str) -> Words {
    let given = given.replace("\r\n", "\n").replace('\r', "\n");
    let plain = seen(&given);
    let mut text = String::with_capacity(plain.len());
    for (at, c) in plain.char_indices() {
        text.push(c);
        let after = &plain[at + c.len_utf8()..];
        if (c == '<' && is_mark(after)) || (c == '[' && (after.starts_with("INST]") || after.starts_with("/INST]"))) {
            text.push(' ');
        }
    }
    let told = plain.to_lowercase().split_whitespace().collect::<Vec<_>>().join(" ");
    let found = [
        (Found::Hidden, plain != given),
        (Found::Marks, text != plain),
        (Found::Orders, ORDERS.iter().any(|order| told.contains(order))),
    ];
    Words { text, found: found.into_iter().filter_map(|(what, was)| was.then_some(what)).collect() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn answers_the_vectors_that_every_language_answers() {
        let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/words-v1.json")).unwrap();
        assert_eq!(all["marks"], Value::from(MARKS.to_vec()));
        assert_eq!(all["orders"], Value::from(ORDERS.to_vec()));
        let cases = all["cases"].as_array().unwrap();
        assert!(cases.len() > 5);
        for case in cases {
            let words = parse_words(case["given"].as_str().unwrap());
            assert_eq!(words.text, case["text"].as_str().unwrap(), "{}", case["why"]);
            let found: Vec<Value> = words.found.iter().map(|f| format!("{f:?}").to_lowercase().into()).collect();
            assert_eq!(Value::from(found), case["found"], "{}", case["why"]);
            assert_eq!(parse_words(&words.text).text, words.text);
        }
    }
}
