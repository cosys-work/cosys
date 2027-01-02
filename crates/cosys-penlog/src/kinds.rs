//! One definition for each kind of record, from a Rust type: `Deserialize` reads what a record holds, and `Serialize` says
//! what was read of it. [`Kinds`] is a door made of them. `kind` and `kindsOf` are the same in `@cosys/penlog`.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;

use crate::diff::{check_form, is_diff};
use crate::archetype::Archetype;
use crate::json::canonical_json;
use crate::log::{Door, Verdict};
use crate::members::MEMBERSHIP;
use crate::record::Record;
use crate::sealed::Opened;
use crate::seals::{SEAL, STAMP};
use crate::stolen::{StolenKeys, STOLEN_KEY};
use crate::words::parse_words;

type Read = dyn Fn(&Value) -> Result<Value, String> + Send + Sync;

/// What a concept holds, by the type that reads it.
pub struct RecordKind {
    concept: String,
    read: Box<Read>,
    drops_unknown: bool,
    deletable: bool,
    plain: bool,
    agentic: bool,
    diffs: bool,
    archetype: Option<Archetype>,
}

/// `reading@1`: a name without spaces, and a version from 1 up.
fn is_versioned(concept: &str) -> bool {
    concept.split_once('@').is_some_and(|(name, version)| {
        let named = !name.is_empty() && !name.contains(char::is_whitespace);
        named && !version.starts_with('0') && !version.is_empty() && version.bytes().all(|b| b.is_ascii_digit())
    })
}

impl RecordKind {
    /// A kind that is read as `T`. The error is that its name has no version, as `reading@1` has, so it could never change.
    ///
    /// A body with a field that `T` does not know is refused, so that nothing is lost without a word. Without that, serde
    /// would leave it out. A field that is null counts as left out when the type does not write it back, as with
    /// `skip_serializing_if`.
    pub fn of<T: DeserializeOwned + Serialize + 'static>(concept: &str) -> Result<RecordKind, String> {
        RecordKind::checked(concept, |_: &T| Ok(()))
    }

    /// The same, with a rule that the type cannot say. It gives the reason why a value is refused.
    pub fn checked<T: DeserializeOwned + Serialize + 'static>(
        concept: &str,
        rule: impl Fn(&T) -> Result<(), String> + Send + Sync + 'static,
    ) -> Result<RecordKind, String> {
        if !is_versioned(concept) {
            return Err(format!("{concept} has no version, as reading@1 has, so it could never change"));
        }
        let read = move |body: &Value| {
            let value = T::deserialize(body).map_err(|e| e.to_string())?;
            rule(&value)?;
            serde_json::to_value(&value).map_err(|e| e.to_string())
        };
        Ok(RecordKind { concept: concept.to_owned(), read: Box::new(read), drops_unknown: false, deletable: false, plain: false, agentic: false, archetype: None, diffs: false })
    }

    /// Leaves out the fields that the type does not know, where a body that has one is refused otherwise.
    pub fn drops_unknown(self) -> RecordKind {
        RecordKind { drops_unknown: true, ..self }
    }

    /// Lets in a record whose body is null, which is how `delete` of `@cosys/prismql` ends another. It is refused otherwise,
    /// unless the type reads a null. The log itself refuses one that names no request to delete.
    pub fn deletable(self) -> RecordKind {
        RecordKind { deletable: true, ..self }
    }

    /// Writes its records open in a log: signed, and not encrypted. A first read has nothing to
    /// open, so it is faster. **Such a record can never be redacted**, and whoever has its tile can read it, a mailbox too. So a kind that
    /// can be about a person is best left without it. Say nothing, and its records are encrypted.
    pub fn plain(self) -> RecordKind {
        RecordKind { plain: true, ..self }
    }

    /// For a kind whose text a model will read, or a model wrote. Once the type has read a body, and before it is encrypted,
    /// characters that nobody can see are taken out of its text, and the marks that models read as their own are broken with
    /// a space. Words that read as orders are kept, as [`crate::parse_words`] tells.
    pub fn agentic(self) -> RecordKind {
        RecordKind { agentic: true, ..self }
    }

    /// Lets in records that hold only what changed since the version they replace, as `withDiffs` of `@cosys/penlog` does. The
    /// door holds such a one to its form alone, since the version it was made of may come later. Every read gives it whole, and holds
    /// that to the type. The error is that the kind is agentic: its text is cleaned at the door, whole.
    pub fn with_diffs(self) -> Result<RecordKind, String> {
        if self.agentic || self.deletable {
            return Err(format!("{} is cleaned at the door or has records that end others, so it takes no diffs", self.concept));
        }
        if matches!(self.archetype, Some(Archetype::Of(_))) {
            return Err(format!("{} has no versions, so nothing says what a diff is of", self.concept));
        }
        Ok(RecordKind { diffs: true, ..self })
    }

    /// How its records of one entity merge: `Archetype::Versioned(Shape::Categorical)`, `Shape::Monoidal`, or a [`crate::Shape::product`] of parts.
    /// [`crate::Log::value`] then gives what they come to, and a body that cannot be merged so is refused.
    pub fn archetype(self, archetype: impl Into<Archetype>) -> RecordKind {
        RecordKind { archetype: Some(archetype.into()), ..self }
    }

    /// Whether its records are written open.
    pub fn is_plain(&self) -> bool {
        self.plain
    }

    /// Its name and version.
    pub fn concept(&self) -> &str {
        &self.concept
    }

    /// Reads a body, and gives what is to be kept of it, or why it is refused.
    pub fn read(&self, body: &Value) -> Result<Value, String> {
        if self.diffs && is_diff(body) {
            return check_form(body).map(|()| body.clone()).map_err(|e| e.to_string());
        }
        let read = (self.read)(body)?;
        let mut lost = Vec::new();
        if !self.drops_unknown {
            dropped(body, &read, "", &mut lost);
        }
        if lost.is_empty() {
            if !self.agentic {
                return self.fitting(read);
            }
            // Checked once more, since text of nothing but unseen characters is now empty, and would be kept and never read again.
            let clean = (self.read)(&cleaned(read)).map_err(|why| format!("without what nobody can see in it, {why}"))?;
            return self.fitting(clean);
        }
        let them = if lost.len() > 1 { "them" } else { "it" };
        Err(format!("{} would be left out, since {} does not keep {them}", lost.join(" and "), self.concept))
    }

    fn fitting(&self, body: Value) -> Result<Value, String> {
        self.archetype.as_ref().and_then(|a| a.misfit(&body)).map_or(Ok(body), Err)
    }
}

/// The same value, with each text in it as a model may read it. A name of a field is its kind's own, and stays.
fn cleaned(value: Value) -> Value {
    match value {
        Value::String(text) => parse_words(&text).text.into(),
        Value::Array(all) => all.into_iter().map(cleaned).collect(),
        Value::Object(all) => Value::Object(all.into_iter().map(|(name, value)| (name, cleaned(value))).collect()),
        other => other,
    }
}

/// The paths of what was given and is not in what was read of it.
fn dropped(given: &Value, read: &Value, path: &str, lost: &mut Vec<String>) {
    let at = |name: &str| if path.is_empty() { name.to_owned() } else { format!("{path}.{name}") };
    let mut look = |name: &str, value: &Value, kept: Option<&Value>| match kept {
        Some(kept) => dropped(value, kept, &at(name), lost),
        None => lost.push(at(name)),
    };
    match (given, read) {
        (Value::Object(given), Value::Object(read)) => given.iter().for_each(|(name, value)| look(name, value, read.get(name))),
        (Value::Array(given), Value::Array(read)) => {
            given.iter().enumerate().for_each(|(i, value)| look(&i.to_string(), value, read.get(i)));
        }
        _ => {}
    }
}

/// A door that reads these kinds and no others, and asks a function who may write. Changes of membership, seals and stamps
/// are known without a kind, with an empty body, since they say all in their refs.
///
/// ```
/// use cosys_penlog::*;
/// use serde::{Deserialize, Serialize};
///
/// #[derive(Serialize, Deserialize)]
/// struct Note {
///     text: String,
/// }
///
/// let ana = MemorySigner::from_secret([7; 32]);
/// let log = Log::open(Parts {
///     engine: Box::new(MemoryEngine::default()),
///     vault: Box::new(MemoryVault::default()),
///     door: Box::new(Kinds::new([RecordKind::of::<Note>("note@1")?], |_: &Record| Verdict::Yes)?),
///     signer: Some(Box::new(ana)),
///     interest: None,
/// })?;
/// let note = |body| Draft { concept: "note@1".into(), stamp: 1, entity: "thing:1".into(), refs: vec![], body };
/// log.append(&[note(serde_json::json!({ "text": "a note" }))])?;
/// assert!(log.append(&[note(serde_json::json!({ "text": 1 }))]).is_err());
/// assert!(log.append(&[note(serde_json::json!({ "text": "a note", "by": "ana" }))]).is_err());
/// # Ok::<(), Box<dyn std::error::Error>>(())
/// ```
pub struct Kinds {
    kinds: BTreeMap<String, RecordKind>,
    may_write: Box<dyn Fn(&Record) -> Verdict + Send + Sync>,
    acts_for: Option<Box<ActsFor>>,
    stolen: Option<Arc<StolenKeys>>,
}

type ActsFor = dyn Fn(&str, &str) -> bool + Send + Sync;

impl Kinds {
    /// `may_write` answers as [`Door::may_write`] does. The error is that two kinds have the same name and version.
    pub fn new(
        kinds: impl IntoIterator<Item = RecordKind>,
        may_write: impl Fn(&Record) -> Verdict + Send + Sync + 'static,
    ) -> Result<Kinds, String> {
        let mut by_name = BTreeMap::new();
        for kind in kinds {
            if let Some(twice) = by_name.insert(kind.concept.clone(), kind) {
                return Err(format!("{} is there twice", twice.concept));
            }
        }
        Ok(Kinds { kinds: by_name, may_write: Box::new(may_write), acts_for: None, stolen: None })
    }

    /// Who acts for whom, as [`Door::acts_for`] says. Without it an owner acts for itself.
    pub fn acting(self, acts_for: impl Fn(&str, &str) -> bool + Send + Sync + 'static) -> Kinds {
        Kinds { acts_for: Some(Box::new(acts_for)), ..self }
    }

    /// Who may report a stolen key, as [`Door::stolen`] says.
    pub fn with_stolen(self, stolen: Arc<StolenKeys>) -> Kinds {
        Kinds { stolen: Some(stolen), ..self }
    }

    /// What differs from what was saved, in words, for a test that expects none. `saved` is what `describedKinds` of
    /// `@cosys/penlog` gives, so one file holds both languages to the same reading.
    ///
    /// A Rust type does not describe itself, so **the samples alone are compared**: give one for each field and rule. A field
    /// that was added with a default shows once a sample goes without it.
    pub fn changed(&self, saved: &Value) -> Vec<String> {
        let none = serde_json::Map::new();
        let saved = saved.as_object().unwrap_or(&none);
        let mut out = Vec::new();
        for (name, was) in saved {
            let Some(kind) = self.kinds.get(name) else {
                out.push(format!("{name} is gone, and records of it can still arrive: keep it"));
                continue;
            };
            match (was["delete"] == true, kind.deletable) {
                (true, false) => out.push(format!("{name} no longer lets a record be ended, and there may be some that were: make it deletable")),
                (false, true) => out.push(format!("{name} now lets a record be ended: save it")),
                _ => {}
            }
            match (was["plain"] == true, kind.plain) {
                (true, false) => out.push(format!("{name} is encrypted from now on, and what was written open stays open: save it")),
                (false, true) => out.push(format!("{name} is now written open, so new records of it can never be redacted: save it")),
                _ => {}
            }
            match (was["agentic"] == true, kind.agentic) {
                (true, false) => out.push(format!("{name} no longer has its text cleaned for a model: keep it agentic")),
                (false, true) => out.push(format!("{name} now has its text cleaned for a model, which reads old records otherwise: begin a new version")),
                _ => {}
            }
            let archetype = kind.archetype.as_ref().map(Archetype::to_json).unwrap_or_default();
            if canonical_json(&was["archetype"]) != canonical_json(&archetype) {
                out.push(if was["archetype"].is_null() {
                    format!("{name} now says how its records merge: save it")
                } else {
                    format!("{name} no longer merges as it did, so old records would come to something else: keep its archetype, or begin a new version")
                });
            }
            let samples = was["samples"].as_array().map_or(&[][..], Vec::as_slice);
            if samples.is_empty() {
                out.push(format!("{name} was saved without samples, so there is nothing to hold it to"));
            }
            for sample in samples {
                let then = if sample["refused"] == true { None } else { Some(canonical_json(&sample["reads"])) };
                let now = kind.read(&sample["given"]).ok().map(|read| canonical_json(&read));
                if now != then {
                    let said = |x: Option<String>| x.unwrap_or_else(|| "refused".to_owned());
                    out.push(format!(
                        "{name} reads {} as {}, and it was {}: leave it, and begin a new version",
                        canonical_json(&sample["given"]),
                        said(now),
                        said(then)
                    ));
                }
            }
        }
        out.extend(self.kinds.keys().filter(|name| !saved.contains_key(*name)).map(|name| format!("{name} is new: save it")));
        out
    }
}

fn is_empty(body: &Value) -> bool {
    body.is_null() || body.as_object().is_some_and(serde_json::Map::is_empty)
}

impl Door for Kinds {
    fn may_write(&self, record: &Record) -> Verdict {
        (self.may_write)(record)
    }
    fn content(&self, concept: &str, content: Opened) -> Result<Opened, String> {
        if let Some(kind) = self.kinds.get(concept) {
            if kind.deletable && content.body.is_null() {
                return Ok(content);
            }
            return Ok(Opened { body: kind.read(&content.body)?, ..content });
        }
        match concept {
            MEMBERSHIP | SEAL | STAMP | STOLEN_KEY if is_empty(&content.body) => Ok(content),
            MEMBERSHIP | SEAL | STAMP | STOLEN_KEY => Err("it says all in its refs, so its body is empty".into()),
            _ => Err("its concept is not known here".into()),
        }
    }
    fn stolen(&self) -> Option<&StolenKeys> {
        self.stolen.as_deref()
    }
    fn is_plain(&self, concept: &str) -> bool {
        self.kinds.get(concept).is_some_and(RecordKind::is_plain)
    }
    fn takes_diffs(&self, concept: &str) -> bool {
        self.kinds.get(concept).is_some_and(|kind| kind.diffs)
    }
    fn archetype(&self, concept: &str) -> Option<&Archetype> {
        self.kinds.get(concept)?.archetype.as_ref()
    }
    fn acts_for(&self, who: &str, owner: &str) -> bool {
        self.acts_for.as_ref().map_or(who == owner, |acts_for| acts_for(who, owner))
    }
}
