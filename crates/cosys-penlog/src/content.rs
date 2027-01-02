//! What is sealed of a record: its entity and its body, as bytes.
//!
//! `[ [ [path, kind, bytes] ... ], entity, JSON ]` in deterministic CBOR, and zeros up to a multiple of 64 bytes.
//! The long lists of numbers in a body are bytes here, and each leaves `null` in the JSON at its path: a text for
//! the key of an object, a number for a place in a list. JSON does not end in a zero, so the padding is told from it.

use cbor_core::Value as Cbor;
use serde_json::{Map, Value};

use crate::json::{by_key, canonical_json};

/// Lengths are rounded up to this many bytes, so that they say less about the content.
const BLOCK: usize = 64;
/// A shorter list stays in the JSON, where it takes about as little.
const LEAST: usize = 16;

/// The narrowest kind that holds every number exactly, and the numbers in it, the least byte first.
pub(crate) fn packed(items: &[Value]) -> Option<(&'static str, Vec<u8>)> {
    // As JavaScript has them: every number is a double, and there is one zero.
    let xs: Vec<f64> = items.iter().map(|x| x.as_f64().filter(|x| x.is_finite()).map(|x| x + 0.0)).collect::<Option<_>>()?;
    let whole = xs.iter().all(|x| x.trunc() == *x);
    let within = |low: f64, high: f64| whole && xs.iter().all(|x| (low..=high).contains(x));
    Some(if within(0.0, 255.0) {
        ("u8", xs.iter().map(|x| *x as u8).collect())
    } else if within(i16::MIN.into(), i16::MAX.into()) {
        ("i16", xs.iter().flat_map(|x| (*x as i16).to_le_bytes()).collect())
    } else if within(i32::MIN.into(), i32::MAX.into()) {
        ("i32", xs.iter().flat_map(|x| (*x as i32).to_le_bytes()).collect())
    } else if xs.iter().all(|x| f64::from(*x as f32) == *x) {
        ("f32", xs.iter().flat_map(|x| (*x as f32).to_le_bytes()).collect())
    } else {
        ("f64", xs.iter().flat_map(|x| x.to_le_bytes()).collect())
    })
}

fn each<const N: usize>(bytes: &[u8], read: fn([u8; N]) -> f64) -> Option<Vec<Value>> {
    let (all, []) = bytes.as_chunks::<N>() else { return None };
    all.iter().map(|b| number(read(*b))).collect()
}

fn unpacked(kind: &str, bytes: &[u8]) -> Option<Vec<Value>> {
    match kind {
        "u8" => each(bytes, |[b]: [u8; 1]| b.into()),
        "i16" => each(bytes, |b| i16::from_le_bytes(b).into()),
        "i32" => each(bytes, |b| i32::from_le_bytes(b).into()),
        "f32" => each(bytes, |b| f32::from_le_bytes(b).into()),
        "f64" => each(bytes, f64::from_le_bytes),
        _ => None,
    }
}

/// A number as `serde_json` reads it from the text JavaScript writes: a whole one is no float.
pub(crate) fn number(x: f64) -> Option<Value> {
    if x.trunc() != x || x.abs() >= 1e21 {
        return x.is_finite().then(|| x.into());
    }
    Some(if x >= 0.0 && x < u64::MAX as f64 {
        (x as u64).into()
    } else if x < 0.0 && x >= i64::MIN as f64 {
        (x as i64).into()
    } else {
        x.into()
    })
}

/// The value without its long lists of numbers, which go to `out` in the order they are met.
fn without(value: &Value, path: &mut Vec<Cbor<'static>>, out: &mut Vec<Cbor<'static>>) -> Value {
    match value {
        Value::Array(items) => {
            if let Some((kind, bytes)) = (items.len() >= LEAST).then(|| packed(items)).flatten() {
                out.push(Cbor::Array(vec![Cbor::Array(path.clone()), Cbor::from(kind.to_owned()), Cbor::from(bytes)]));
                return Value::Null;
            }
            let inside = |(i, x): (usize, &Value)| {
                path.push(Cbor::from(i as u64));
                let x = without(x, path, out);
                path.pop();
                x
            };
            Value::Array(items.iter().enumerate().map(inside).collect())
        }
        Value::Object(map) => {
            let inside = |(k, x): (&String, &Value)| {
                path.push(Cbor::from(k.clone()));
                let x = without(x, path, out);
                path.pop();
                (k.clone(), x)
            };
            let mut entries: Vec<_> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| by_key(a, b));
            Value::Object(entries.into_iter().map(inside).collect())
        }
        plain => plain.clone(),
    }
}

/// The bytes to seal.
pub(crate) fn content_bytes(entity: &str, body: &Value) -> Vec<u8> {
    let mut lists = Vec::new();
    let rest = without(body, &mut Vec::new(), &mut lists);
    let parts = vec![Cbor::Array(lists), Cbor::from(entity.to_owned()), Cbor::from(canonical_json(&rest))];
    let mut out = Cbor::Array(parts).encode();
    out.resize(out.len().next_multiple_of(BLOCK), 0);
    out
}

/// What was sealed, or `None` when it is not in this form.
pub(crate) fn read_content(bytes: &[u8]) -> Option<(String, Value)> {
    let end = bytes.iter().rposition(|b| *b != 0)? + 1;
    let Cbor::Array(parts) = Cbor::decode_owned(&bytes[..end]).ok()? else { return None };
    let [Cbor::Array(lists), entity, rest] = parts.as_slice() else { return None };
    let mut body: Value = serde_json::from_str(rest.as_str().ok()?).ok()?;
    for list in lists {
        let Cbor::Array(parts) = list else { return None };
        let [Cbor::Array(path), kind, data] = parts.as_slice() else { return None };
        let mut at = &mut body;
        for step in path {
            at = match at {
                Value::Array(items) => items.get_mut(step.to_u32().ok()? as usize)?,
                Value::Object(map) => at_key(map, step)?,
                _ => return None,
            };
        }
        if !at.is_null() {
            return None;
        }
        *at = Value::Array(unpacked(kind.as_str().ok()?, data.as_bytes().ok()?)?);
    }
    Some((entity.as_str().ok()?.to_owned(), body))
}

fn at_key<'a>(map: &'a mut Map<String, Value>, step: &Cbor) -> Option<&'a mut Value> {
    map.get_mut(step.as_str().ok()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::signed::hex;
    use serde_json::json;

    #[test]
    fn is_the_same_bytes_as_in_typescript() {
        let all: Vec<Value> = serde_json::from_str(include_str!("../../../packages/penlog/vectors/content.json")).unwrap();
        assert!(all.len() > 8);
        for x in &all {
            let (entity, body, bytes) = (x["entity"].as_str().unwrap(), &x["body"], x["bytes"].as_str().unwrap());
            let mine = content_bytes(entity, body);
            assert_eq!(hex(&mine), bytes);
            assert_eq!(read_content(&mine), Some((entity.to_owned(), body.clone())));
        }
    }

    #[test]
    fn what_is_not_content_is_refused() {
        let of = |lists: Vec<Cbor<'static>>, rest: &str| {
            read_content(&Cbor::Array(vec![Cbor::Array(lists), Cbor::from("e".to_owned()), Cbor::from(rest.to_owned())]).encode())
        };
        let list = |path: Vec<Cbor<'static>>, kind: &str, bytes: Vec<u8>| {
            Cbor::Array(vec![Cbor::Array(path), Cbor::from(kind.to_owned()), Cbor::from(bytes)])
        };
        let key = |k: &str| Cbor::from(k.to_owned());
        assert_eq!(of(vec![list(vec![key("v")], "i16", vec![1, 0, 255, 255])], r#"{"v":null}"#), Some(("e".into(), json!({ "v": [1, -1] }))));
        let bad = [
            (list(vec![key("v")], "i16", vec![1]), r#"{"v":null}"#),
            (list(vec![key("v")], "i8", vec![1]), r#"{"v":null}"#),
            (list(vec![key("v")], "u8", vec![1]), r#"{"v":1}"#),
            (list(vec![key("w")], "u8", vec![1]), r#"{"v":null}"#),
            (list(vec![Cbor::from(0u64)], "u8", vec![1]), r#"{"0":null}"#),
            (list(vec![key("0")], "u8", vec![1]), "[null]"),
            (list(vec![], "f64", f64::NAN.to_le_bytes().to_vec()), "null"),
        ];
        for (list, rest) in bad {
            assert_eq!(of(vec![list], rest), None);
        }
        let twice = list(vec![], "u8", vec![1]);
        assert_eq!(of(vec![twice.clone(), twice], "null"), None);
        for bytes in [&b""[..], &[0; 64], b"{\"entity\":\"e\",\"body\":1}"] {
            assert_eq!(read_content(bytes), None);
        }
    }
}
