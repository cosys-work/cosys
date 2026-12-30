//! JSON text exactly as `@cosys/prismql`'s `canonicalJson` writes it. Ids and tiles are hashes of such
//! text, so one character of difference is another record.

use std::cmp::Ordering;

use serde_json::Value;

/// A record's body nests at most this many lists and objects in one another. Every implementation
/// keeps to it, since one that read deeper would hold records the others refuse.
pub(crate) const MOST_DEEP: usize = 100;

pub(crate) fn is_deep(value: &Value) -> bool {
    fn within(value: &Value, left: usize) -> bool {
        match value {
            Value::Array(items) => left > 0 && items.iter().all(|x| within(x, left - 1)),
            Value::Object(map) => left > 0 && map.values().all(|x| within(x, left - 1)),
            _ => true,
        }
    }
    !within(value, MOST_DEEP)
}

/// The value as JavaScript's `JSON.stringify` writes it, with the keys of every object in order.
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write(value, &mut out);
    out
}

pub(crate) fn write_text(text: &str, out: &mut String) {
    // serde_json and JSON.stringify escape the same characters, and in the same way.
    out.push_str(&Value::from(text).to_string());
}

fn write(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        // Every number is a double there, whole or not.
        Value::Number(n) => out.push_str(&number(n.as_f64().unwrap_or(f64::NAN))),
        Value::String(s) => write_text(s, out),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut entries: Vec<_> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| by_key(a, b));
            out.push('{');
            for (i, (key, item)) in entries.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_text(key, out);
                out.push(':');
                write(item, out);
            }
            out.push('}');
        }
    }
}

/// JavaScript's order of text: by UTF-16 unit, which is not the order of UTF-8 bytes.
pub(crate) fn by_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// A key that JavaScript takes for an index: `"0"` to `"4294967294"`, written the shortest way.
fn index(key: &str) -> Option<u32> {
    let n: u32 = key.parse().ok()?;
    (n != u32::MAX && n.to_string() == key).then_some(n)
}

/// An object there gives its index keys first, by number, whatever order they were added in.
pub(crate) fn by_key(a: &str, b: &str) -> Ordering {
    match (index(a), index(b)) {
        (Some(a), Some(b)) => a.cmp(&b),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => by_utf16(a, b),
    }
}

/// ECMA-262's `Number::toString`. Rust gives the same shortest digits and writes them another way.
fn number(x: f64) -> String {
    if !x.is_finite() {
        return "null".into();
    }
    if x == 0.0 {
        return "0".into();
    }
    let shortest = format!("{:e}", x.abs());
    // Two texts as short can be as near. JavaScript takes the even one, as rounding to that length does.
    let places = shortest.find('e').expect("a float in scientific form has an exponent").saturating_sub(2);
    let rounded = format!("{:.places$e}", x.abs());
    let text = if rounded.parse() == Ok(x.abs()) { rounded } else { shortest };
    let (mantissa, exponent) = text.split_once('e').expect("a float in scientific form has an exponent");
    let digits = mantissa.replace('.', "");
    let count = digits.len() as i32;
    // The value is 0.digits times ten to the power of `point`.
    let point = exponent.parse::<i32>().expect("an exponent is a whole number") + 1;
    let zeros = |n: i32| "0".repeat(n as usize);
    let plain = if count <= point && point <= 21 {
        format!("{digits}{}", zeros(point - count))
    } else if 0 < point && point <= 21 {
        let (whole, rest) = digits.split_at(point as usize);
        format!("{whole}.{rest}")
    } else if -6 < point && point <= 0 {
        format!("0.{}{digits}", zeros(-point))
    } else {
        let (first, rest) = digits.split_at(1);
        let dot = if rest.is_empty() { "" } else { "." };
        format!("{first}{dot}{rest}e{}{}", if point > 0 { '+' } else { '-' }, (point - 1).abs())
    };
    if x < 0.0 {
        format!("-{plain}")
    } else {
        plain
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_come_in_javascripts_order() {
        let value: Value =
            serde_json::from_str(r#"{"b":1,"10":1,"9":1,"01":1,"\ufb01":1,"\ud83d\ude00":1,"a":{"z":[],"y":{}},"4294967295":1}"#).unwrap();
        // Node: canonicalJson of the same object. The emoji is above U+FB01 and sorts before it in UTF-16.
        assert_eq!(canonical_json(&value), "{\"9\":1,\"10\":1,\"01\":1,\"4294967295\":1,\"a\":{\"y\":{},\"z\":[]},\"b\":1,\"😀\":1,\"ﬁ\":1}");
    }

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        for (x, text) in [
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1.25e21, "1.25e+21"),
            (123456789012345680000.0, "123456789012345680000"),
            (1e-6, "0.000001"),
            (1.5e-7, "1.5e-7"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e+308"),
            (0.1 + 0.2, "0.30000000000000004"),
            (9007199254740993.0, "9007199254740992"),
        ] {
            assert_eq!(number(x), text);
        }
    }
}
