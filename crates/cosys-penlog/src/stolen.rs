//! Keys that were stolen, and what becomes of what they signed. A report names the key and the records by it that
//! count. From then on a record by that key waits at the door until a report says that it counts or refuses it, and nothing
//! that was held before is closed by a report alone. Of a record that one report counts and another refuses, it counts.
//!
//! All of it is in the refs, which a sealed record leaves readable. `@cosys/penlog`'s `stolen.ts` says what each role means and
//! why, and both are held to `../vectors/stolen.json`.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;

use crate::engine::lock;
use crate::log::Verdict;
use crate::members::{refs_to, targets, MEMBERSHIP};
use crate::record::{Record, Relation};
use crate::seals::{COUNTS, REFUSES, SEAL, STAMP};
use crate::signed::{is_open, SIGNATURE};

/// A report: a key was stolen, and these of its records count.
pub const STOLEN_KEY: &str = "stolen-key@1";
/// Points from a report at the key that was stolen.
pub const STOLEN: &str = "stolen";

/// How many records one report names, at most.
const ON_A_REPORT: usize = 10_000;

/// What others stand on. It waits until it is counted, and one that came before the report is undone by another change.
fn is_stood_on(concept: &str) -> bool {
    is_open(concept) || [SIGNATURE, MEMBERSHIP, SEAL, STAMP, STOLEN_KEY].contains(&concept)
}

#[derive(Default)]
struct Reported {
    keys: BTreeSet<String>,
    /// By the record, whoever said that it counts and whoever refused it.
    counting: BTreeMap<String, BTreeSet<String>>,
    refusing: BTreeMap<String, BTreeSet<String>>,
}

/// What the reports say of a record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Settled {
    /// Also a record by a key that nobody reported.
    Counts,
    Refused,
}

type MayReport = dyn Fn(&Record) -> Verdict + Send + Sync;

/// The reports that are known here. A door gives it to the log by [`Door::stolen`](crate::Door::stolen). The log then reads the reports that
/// it holds, asks this before the door, and closes what is refused.
pub struct StolenKeys {
    known: Mutex<Reported>,
    may_report: Box<MayReport>,
}

impl StolenKeys {
    /// `may_report` says whether the author of a report may make it, as a door does: [`Groups::may_manage`](crate::Groups::may_manage), say, or
    /// that it is the recovery key. Every device must answer alike, and once yes it must stay yes.
    pub fn new(may_report: impl Fn(&Record) -> Verdict + Send + Sync + 'static) -> StolenKeys {
        StolenKeys { known: Mutex::default(), may_report: Box::new(may_report) }
    }

    /// Takes in reports that are held, which passed the door when they came.
    pub fn learn<'r>(&self, records: impl IntoIterator<Item = &'r Record>) {
        let mut known = lock(&self.known);
        for r in records.into_iter().filter(|r| r.concept == STOLEN_KEY) {
            let Some(key) = targets(&r.refs, STOLEN).pop_first() else { continue };
            known.keys.insert(key);
            for id in targets(&r.refs, COUNTS) {
                known.counting.entry(id).or_default().insert(r.author.clone());
            }
            for id in targets(&r.refs, REFUSES) {
                known.refusing.entry(id).or_default().insert(r.author.clone());
            }
        }
    }

    /// Whether this key was reported.
    pub fn has(&self, key: &str) -> bool {
        lock(&self.known).keys.contains(key)
    }

    /// What a door says of a record, where `rest` is what it says when no key is stolen.
    pub fn may_write(&self, r: &Record, rest: impl FnOnce(&Record) -> Verdict) -> Verdict {
        match self.settled(r) {
            None => return Verdict::NotYet,
            // It may share a tile with others, which have to come in. The log shows it as closed.
            Some(Settled::Refused) => return Verdict::Yes,
            Some(Settled::Counts) if r.concept != STOLEN_KEY => return rest(r),
            Some(Settled::Counts) => {}
        }
        let keys = targets(&r.refs, STOLEN);
        if keys.len() != 1 {
            return Verdict::No("a report names one key".into());
        }
        if keys.contains(&r.author) {
            return Verdict::No("a key is reported by another".into());
        }
        match (self.may_report)(r) {
            Verdict::Yes => rest(r),
            said => said,
        }
    }

    /// `None` while it waits to be counted or refused.
    pub fn settled(&self, r: &Record) -> Option<Settled> {
        let known = lock(&self.known);
        // Not by the key itself, which would then speak for whoever stole it.
        let said = |by: &BTreeMap<String, BTreeSet<String>>| by.get(&r.id).is_some_and(|who| who.iter().any(|who| *who != r.author));
        if !known.keys.contains(&r.author) || said(&known.counting) {
            return Some(Settled::Counts);
        }
        (said(&known.refusing) && !is_stood_on(&r.concept)).then_some(Settled::Refused)
    }

    /// Whether a report names this record.
    pub(crate) fn names(&self, id: &str) -> bool {
        let known = lock(&self.known);
        known.counting.contains_key(id) || known.refusing.contains_key(id)
    }
}

/// The refs of the reports that say a key was stolen, and which of its records count or do not. There is more than one only
/// when they name very many records: save them all together. Give the epoch its author knows beside them.
pub fn report_of(key: &str, counts: &BTreeSet<String>, refuses: &BTreeSet<String>) -> Vec<Vec<Relation>> {
    let named = [refs_to(COUNTS, counts), refs_to(REFUSES, refuses)].concat();
    let about = || vec![(STOLEN, key).into()];
    if named.is_empty() {
        return vec![about()];
    }
    named.chunks(ON_A_REPORT).map(|some| [about(), some.to_vec()].concat()).collect()
}
