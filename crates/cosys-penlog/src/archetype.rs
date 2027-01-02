//! How the records of one entity come together as one value, by the archetype of their kind. Every device that holds the
//! same records gets the same value, in whatever order they came. `archetypes.ts` of `@cosys/penlog` does the same, held to
//! `vectors/archetypes.json`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde_json::{json, Map, Value};

use crate::json::{by_utf16, canonical_json};

/// How deep products nest.
const DEEPEST: usize = 8;

/// The shape of a value, which fixes how it merges. Null counts as left out everywhere.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Shape {
    /// Valid until a time. The last counts, and whoever reads it judges whether it has ended.
    Ephemeral,
    /// A measurement. All of them are kept, in order.
    Numerical,
    /// Added up. An object adds up field by field.
    Monoidal,
    /// Steps on a path. All of them are kept, in order.
    Categorical,
    /// Joined: the greatest of numbers and the union of lists. An object is joined field by field.
    Algebraic,
    /// The least of numbers. An object is joined field by field.
    Least,
    /// True once one record says so. An object is joined field by field.
    Any,
    /// True while every record says so. An object is joined field by field.
    Every,
    /// The object with the highest number in `rank`, whole. Of two with one rank it is the one whose canonical JSON comes last.
    Ranked,
    /// Named parts, each merged its own way. [`Shape::product`] makes one.
    Product(Product),
}

/// The parts of a product, by name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Product(BTreeMap<String, Shape>);

/// How the records of a kind merge, and whether they have versions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Archetype {
    Of(Shape),
    /// A later record names the one it replaces, and none is erased. The latest counts.
    Versioned(Shape),
}

impl From<Shape> for Archetype {
    fn from(shape: Shape) -> Archetype {
        Archetype::Of(shape)
    }
}

const PLAIN: [(&str, Shape); 9] = [
    ("ephemeral", Shape::Ephemeral),
    ("numerical", Shape::Numerical),
    ("monoidal", Shape::Monoidal),
    ("categorical", Shape::Categorical),
    ("algebraic", Shape::Algebraic),
    ("least", Shape::Least),
    ("any", Shape::Any),
    ("every", Shape::Every),
    ("ranked", Shape::Ranked),
];

fn under(path: &str, name: &str) -> String {
    if path.is_empty() { name.to_owned() } else { format!("{path}.{name}") }
}
fn what(path: &str) -> &str {
    if path.is_empty() { "the body" } else { path }
}
fn held(fields: &Map<String, Value>) -> impl Iterator<Item = (&String, &Value)> {
    fields.iter().filter(|(_, value)| !value.is_null())
}
fn sort_of(value: &Value) -> &'static str {
    match value {
        Value::Number(_) => "a number",
        Value::Bool(_) => "true or false",
        Value::Array(_) => "a list",
        _ => "an object",
    }
}

impl Shape {
    /// Named parts, each merged its own way. The error is that there are none, that a name is no plain word, or that they nest too deep.
    pub fn product<'n>(parts: impl IntoIterator<Item = (&'n str, Shape)>) -> Result<Shape, String> {
        let parts: BTreeMap<String, Shape> = parts.into_iter().map(|(name, part)| (name.to_owned(), part)).collect();
        if parts.is_empty() {
            return Err("archetype product has parts by name".into());
        }
        let is_name = |name: &str| {
            name.starts_with(|c: char| c.is_ascii_alphabetic()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        };
        if let Some(name) = parts.keys().find(|name| !is_name(name)) {
            return Err(format!("{name} cannot name a part"));
        }
        let product = Shape::Product(Product(parts));
        if product.depth() > DEEPEST {
            return Err(format!("archetype product is nested deeper than {DEEPEST}"));
        }
        Ok(product)
    }

    /// Whether every plain shape in it passes.
    fn all(&self, test: &dyn Fn(&Shape) -> bool) -> bool {
        match self {
            Shape::Product(Product(parts)) => parts.values().all(|part| part.all(test)),
            plain => test(plain),
        }
    }

    fn depth(&self) -> usize {
        match self {
            Shape::Product(Product(parts)) => 1 + parts.values().map(Shape::depth).max().unwrap_or(0),
            _ => 0,
        }
    }

    fn parse(value: &Value) -> Result<Shape, String> {
        let none = || format!("{value} is no archetype");
        if let Some(fields) = value.as_object().filter(|x| x.len() == 2 && x.get("_tag") == Some(&json!("product"))) {
            let parts = fields.get("parts").and_then(Value::as_object).ok_or_else(none)?;
            let parts = parts.iter().map(|(name, part)| Ok((name.as_str(), Shape::parse(part)?)));
            return Shape::product(parts.collect::<Result<Vec<_>, String>>()?);
        }
        let name = value.as_object().filter(|x| x.len() == 1).map_or(value, |x| &x[x.keys().next().map_or("", String::as_str)]);
        let tagged = value.as_object().is_none_or(|x| x.contains_key("_tag"));
        let found = PLAIN.into_iter().find(|(plain, _)| tagged && name == plain);
        found.map(|(_, shape)| shape).ok_or_else(none)
    }

    fn to_json(&self) -> Value {
        if let Shape::Product(Product(parts)) = self {
            let parts: Map<String, Value> = parts.iter().map(|(name, part)| (name.clone(), part.to_json())).collect();
            return json!({ "_tag": "product", "parts": parts });
        }
        let name = PLAIN.iter().find(|(_, shape)| shape == self).map(|(name, _)| *name);
        json!({ "_tag": name })
    }

    fn misfit(&self, value: &Value, path: &str) -> Option<String> {
        let in_fields = |fields: &Map<String, Value>| held(fields).find_map(|(name, value)| self.misfit(value, &under(path, name)));
        match (self, value) {
            (Shape::Monoidal | Shape::Least, Value::Number(_)) | (Shape::Algebraic, Value::Number(_) | Value::Array(_)) => None,
            (Shape::Any | Shape::Every, Value::Bool(_)) => None,
            (Shape::Ranked, _) if value.get("rank").is_some_and(Value::is_number) => None,
            (Shape::Ranked, _) => Some(format!("{} is chosen by its rank, and it has no number in rank", what(path))),
            (Shape::Monoidal | Shape::Algebraic | Shape::Least | Shape::Any | Shape::Every, Value::Object(fields)) => in_fields(fields),
            (Shape::Monoidal, _) => Some(format!("{} is added up, and it is not a number", what(path))),
            (Shape::Algebraic, _) => Some(format!("{} is joined, and it is neither a list nor a number", what(path))),
            (Shape::Least, _) => Some(format!("{} is joined by the least, and it is not a number", what(path))),
            (Shape::Any | Shape::Every, _) => Some(format!("{} is joined as true or false, and it is neither", what(path))),
            (Shape::Product(Product(parts)), Value::Object(fields)) => held(fields).find_map(|(name, value)| {
                let at = under(path, name);
                match parts.get(name) {
                    Some(part) => part.misfit(value, &at),
                    None => Some(format!("{at} is not a part of the archetype")),
                }
            }),
            (Shape::Product(_), _) => Some(format!("{} is merged by its parts, and it has none", what(path))),
            _ => None,
        }
    }

    /// Of one value or more.
    fn merge(&self, all: &[&Value], path: &str) -> Result<Value, String> {
        match self {
            Shape::Numerical | Shape::Categorical => Ok(all.iter().copied().cloned().collect()),
            Shape::Ephemeral => Ok(all.last().copied().cloned().unwrap_or_default()),
            Shape::Product(Product(parts)) => by_field(all, path, |name, values, at| match parts.get(name) {
                Some(part) => part.merge(values, at),
                None => Err(format!("{at} is not a part of the archetype")),
            }),
            Shape::Ranked => {
                let rank = |x: &Value| x.get("rank").and_then(Value::as_f64).unwrap_or(f64::NEG_INFINITY);
                let of = |a: &Value, b: &Value| {
                    rank(a).partial_cmp(&rank(b)).unwrap_or(Ordering::Equal).then_with(|| by_utf16(&canonical_json(a), &canonical_json(b)))
                };
                Ok(all.iter().copied().max_by(|a, b| of(a, b)).cloned().unwrap_or_default())
            }
            Shape::Monoidal | Shape::Algebraic | Shape::Least | Shape::Any | Shape::Every => {
                let sorts: BTreeSet<&str> = all.iter().map(|x| sort_of(x)).collect();
                if sorts.len() > 1 {
                    let sorts: Vec<&str> = sorts.into_iter().collect();
                    return Err(format!("{} is {} in different records", what(path), sorts.join(" and ")));
                }
                if sorts.contains("a number") {
                    let numbers = all.iter().filter_map(|x| x.as_f64());
                    let out = match self {
                        Shape::Monoidal => numbers.fold(0.0, |a, b| a + b),
                        Shape::Least => numbers.fold(f64::MAX, f64::min),
                        _ => numbers.fold(f64::MIN, f64::max),
                    };
                    return number(out).ok_or_else(|| format!("{} adds up to more than a number holds", what(path)));
                }
                if sorts.contains("true or false") {
                    let mut flags = all.iter().filter_map(|x| x.as_bool());
                    return Ok(Value::Bool(if *self == Shape::Every { flags.all(|x| x) } else { flags.any(|x| x) }));
                }
                if sorts.contains("a list") {
                    let mut seen = HashSet::new();
                    let items = all.iter().filter_map(|x| x.as_array()).flatten();
                    return Ok(items.filter(|x| seen.insert(canonical_json(x))).cloned().collect());
                }
                by_field(all, path, |_, values, at| self.merge(values, at))
            }
        }
    }
}

/// As JSON writes it: a whole number without a point, and zero without a sign.
fn number(x: f64) -> Option<Value> {
    const WHOLE: f64 = 9_007_199_254_740_991.0;
    if x.fract() == 0.0 && x.abs() <= WHOLE {
        #[allow(clippy::cast_possible_truncation)]
        return Some(Value::from(x as i64));
    }
    serde_json::Number::from_f64(x).map(Value::Number)
}

fn by_field(all: &[&Value], path: &str, merge: impl Fn(&str, &[&Value], &str) -> Result<Value, String>) -> Result<Value, String> {
    let mut values: BTreeMap<&String, Vec<&Value>> = BTreeMap::new();
    for (name, value) in all.iter().filter_map(|x| x.as_object()).flat_map(held) {
        values.entry(name).or_default().push(value);
    }
    let fields = values.into_iter().map(|(name, some)| Ok((name.clone(), merge(name, &some, &under(path, name))?)));
    Ok(Value::Object(fields.collect::<Result<_, String>>()?))
}

impl Archetype {
    /// Reads one as `@cosys/meta` writes it: a plain name, or an object with a `_tag`.
    pub fn parse(value: &Value) -> Result<Archetype, String> {
        let fields = value.as_object().filter(|x| x.len() == 2 && x.get("_tag") == Some(&json!("versioned")));
        match fields.and_then(|x| x.get("of")) {
            Some(of) => Ok(Archetype::Versioned(Shape::parse(of)?)),
            None => Ok(Archetype::Of(Shape::parse(value)?)),
        }
    }

    /// As `@cosys/meta` writes it.
    pub fn to_json(&self) -> Value {
        match self {
            Archetype::Of(shape) => shape.to_json(),
            Archetype::Versioned(shape) => json!({ "_tag": "versioned", "of": shape.to_json() }),
        }
    }

    /// Why a body does not fit, or `None` when it does. With versions nothing is merged, so any body fits.
    pub fn misfit(&self, body: &Value) -> Option<String> {
        match self {
            Archetype::Of(shape) => shape.misfit(body, ""),
            Archetype::Versioned(_) => None,
        }
    }

    /// Whether what some records come to can stand in their place when later ones are merged in. Not where every record is kept, since there
    /// the value is a list of bodies, nor with versions, where a later one names what it replaces.
    pub(crate) fn carries_on(&self) -> bool {
        matches!(self, Archetype::Of(shape) if shape.all(&|x| !matches!(x, Shape::Numerical | Shape::Categorical)))
    }

    /// Whether it may also be merged in any order and more than once. The union is left out, since its items stand in the order they came.
    pub(crate) fn in_any_order(&self) -> bool {
        matches!(self, Archetype::Of(shape) if shape.all(&|x| matches!(x, Shape::Least | Shape::Any | Shape::Every | Shape::Ranked)))
    }

    /// What these bodies come to, or `None` for none. They come by stamp and then by id, each once. The error is that a field is of one sort
    /// in one record and of another in the next, or that a sum is more than a number holds.
    pub fn merge(&self, bodies: &[&Value]) -> Result<Option<Value>, String> {
        let Some(last) = bodies.last() else { return Ok(None) };
        match self {
            Archetype::Of(shape) => shape.merge(bodies, "").map(Some),
            Archetype::Versioned(_) => Ok(Some((*last).clone())),
        }
    }
}
