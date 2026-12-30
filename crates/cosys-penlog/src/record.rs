use serde_json::{Map, Value};

/// A typed link from a record to another: a role and the target's id.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Relation {
    pub role: String,
    pub target: String,
}

/// One record as it is stored and sent (`Rec` in `@cosys/meta`).
#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    /// The hash of what was signed, with the signature.
    pub id: String,
    /// `name@version` of the concept it was written against.
    pub concept: String,
    /// The Ed25519 public key that signed it, in lowercase hex.
    pub author: String,
    /// The writer's stamp: a whole number that a double holds exactly.
    pub stamp: i64,
    /// What it is about. Empty once sealed.
    pub entity: String,
    pub refs: Vec<Relation>,
    pub body: Value,
}

/// The largest whole number a double tells from its neighbours.
pub(crate) const MOST: i64 = (1 << 53) - 1;

impl Record {
    /// The record as one JSON object.
    pub fn to_json(&self) -> Value {
        let mut out = self.content();
        out.insert("id".into(), self.id.clone().into());
        Value::Object(out)
    }

    /// Everything but the id.
    pub(crate) fn content(&self) -> Map<String, Value> {
        let refs = self.refs.iter().map(|r| {
            Value::Object(Map::from_iter([
                ("role".to_owned(), Value::from(r.role.clone())),
                ("target".to_owned(), Value::from(r.target.clone())),
            ]))
        });
        Map::from_iter([
            ("author".to_owned(), Value::from(self.author.clone())),
            ("body".to_owned(), self.body.clone()),
            ("concept".to_owned(), Value::from(self.concept.clone())),
            ("entity".to_owned(), Value::from(self.entity.clone())),
            ("refs".to_owned(), refs.collect()),
            ("stamp".to_owned(), Value::from(self.stamp)),
        ])
    }

    /// A record from one JSON object, or `None` when it is not one. Nothing is said of its signature.
    pub fn from_json(value: &Value) -> Option<Record> {
        let text = |key: &str| value.get(key)?.as_str().map(str::to_owned);
        let refs = value.get("refs")?.as_array()?.iter().map(|r| {
            Some(Relation { role: r.get("role")?.as_str()?.to_owned(), target: r.get("target")?.as_str()?.to_owned() })
        });
        Some(Record {
            id: text("id")?,
            concept: text("concept")?,
            author: text("author")?,
            stamp: stamp(value.get("stamp")?.as_f64()?)?,
            entity: text("entity")?,
            refs: refs.collect::<Option<_>>()?,
            body: value.get("body")?.clone(),
        })
    }
}

/// A stamp from a double, if it is a whole number that a double holds exactly.
pub(crate) fn stamp(x: f64) -> Option<i64> {
    (x.trunc() == x && x.abs() <= MOST as f64).then_some(x as i64)
}
