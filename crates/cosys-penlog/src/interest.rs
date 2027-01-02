//! What a device takes from others. It says what the device does not have: a record outside its
//! interest was never asked for, which is something else than a record that has not come.

use std::collections::BTreeSet;

use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::diff::WHOLE_VERSION;
use crate::stolen::STOLEN_KEY;
use crate::signed::{hex, ATTEST, COMMITMENT, KEY_MOVE, SIGNATURE};
use crate::tile::Tile;

/// A record is taken when any one of these names it: its concept, or an id that one of its refs points at. So
/// every name added takes more, which is unlike a scan, whose lists each narrow it. A sealed record hides its
/// entity, so nothing can be asked for by that. An interest tells whoever is asked what this device looks for.
///
/// The set of names is what orders two interests: one takes all that the other takes when it contains it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Interest {
    pub concepts: BTreeSet<String>,
    pub targets: BTreeSet<String>,
}

/// What was asked of a source that the source itself does not take.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Lack {
    Nothing,
    These(Interest),
    /// Everything was asked of a source that takes only some.
    TheRest,
}

/// Whether `a` takes all that `b` takes. `None` takes everything.
pub fn covers(a: Option<&Interest>, b: Option<&Interest>) -> bool {
    match (a, b) {
        (None, _) => true,
        (Some(_), None) => false,
        (Some(a), Some(b)) => a.concepts.is_superset(&b.concepts) && a.targets.is_superset(&b.targets),
    }
}

impl Interest {
    pub fn new<'n>(concepts: impl IntoIterator<Item = &'n str>, targets: impl IntoIterator<Item = &'n str>) -> Interest {
        let set = |names: Vec<&str>| names.into_iter().map(str::to_owned).collect();
        Interest { concepts: set(concepts.into_iter().collect()), targets: set(targets.into_iter().collect()) }
    }

    /// The least interest that contains both.
    pub fn joined(&self, other: &Interest) -> Interest {
        Interest { concepts: &self.concepts | &other.concepts, targets: &self.targets | &other.targets }
    }

    /// With the log's own records of keys, signatures and commitments, so that an erasure reaches every
    /// device, whatever it asks for.
    pub(crate) fn with_own(mut self) -> Interest {
        self.concepts.extend([COMMITMENT, ATTEST, KEY_MOVE, SIGNATURE, STOLEN_KEY, WHOLE_VERSION].map(str::to_owned));
        self
    }

    /// Whether some record in the tile is one it takes. A tile comes whole, so the others come too.
    pub(crate) fn wants(&self, tile: &Tile) -> bool {
        tile.records.iter().any(|r| self.concepts.contains(&r.concept) || r.refs.iter().any(|x| self.targets.contains(&x.target)))
    }

    /// The same JSON as `@cosys/penlog`'s, with an empty list left out.
    pub fn to_json(&self) -> Value {
        let lists = [("concepts", &self.concepts), ("targets", &self.targets)];
        let named = lists.into_iter().filter(|(_, names)| !names.is_empty());
        Value::Object(Map::from_iter(named.map(|(list, names)| (list.to_owned(), names.iter().cloned().collect()))))
    }

    /// `None` for what is not an interest, or asks for something a sealed record hides.
    pub fn from_json(value: &Value) -> Option<Interest> {
        let object = value.as_object()?;
        if object.keys().any(|k| k != "concepts" && k != "targets") {
            return None;
        }
        let names = |list: &str| match object.get(list) {
            None => Some(BTreeSet::new()),
            Some(names) => names.as_array()?.iter().map(|x| x.as_str().map(str::to_owned)).collect(),
        };
        Some(Interest { concepts: names("concepts")?, targets: names("targets")? })
    }

    /// A short name for it, for a store's own notes.
    pub(crate) fn mark(&self) -> String {
        hex(&Sha256::digest(self.to_json().to_string())[..16])
    }
}

pub(crate) fn lack(asked: Option<&Interest>, takes: Option<&Interest>) -> Lack {
    match (asked, takes) {
        _ if covers(takes, asked) => Lack::Nothing,
        (Some(asked), Some(takes)) => {
            Lack::These(Interest { concepts: &asked.concepts - &takes.concepts, targets: &asked.targets - &takes.targets })
        }
        _ => Lack::TheRest,
    }
}
