//! Who belongs to a group, and as of when. A change of membership says which changes its author
//! knew. An epoch is a set of such changes with all that they knew, so epochs are ordered by containment and not
//! by a number: two managers who change a group apart make two epochs, and the next change knows both.
//!
//! All of it is in the refs, which a sealed record leaves readable. They name keys and ids, and never a person.
//! `@cosys/penlog`'s `members.ts` says what each role means, and both are held to `packages/penlog/vectors/members.json`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Mutex;

use crate::bits::Bits;
use crate::engine::lock;
use crate::log::Verdict;
use crate::record::{Record, Relation};

/// A change of a group's membership.
pub const MEMBERSHIP: &str = "membership@1";
/// Points at an earlier change that the author knew. A change that knows none begins a group.
pub const KNOWS: &str = "knows";
/// Points at the key of a new member.
pub const ADDS: &str = "adds";
/// Points at the key of a new member who may change the group too.
pub const MANAGES: &str = "manages";
/// Points at the key of someone who is out.
pub const REMOVES: &str = "removes";
/// On any other record, points at the changes its author knew.
pub const EPOCH: &str = "epoch";

/// Changes waited for at once. Anyone may name one that never comes.
const MOST_WAITING: usize = 1000;

/// A group as it stood when its members knew some of its changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Epoch {
    /// The id of the change that began it.
    pub group: String,
    /// Everyone in it, managers too.
    pub members: BTreeSet<String>,
    pub managers: BTreeSet<String>,
    /// The changes that no other in it knew: enough to name it.
    pub heads: BTreeSet<String>,
    past: Bits,
}

/// By what the two knew: greater when it knew every change the other did, and more. `None` when each knew one
/// that the other did not. Compare only epochs that one [`Groups`] gave.
impl PartialOrd for Epoch {
    fn partial_cmp(&self, other: &Epoch) -> Option<Ordering> {
        match (other.past.within(&self.past), self.past.within(&other.past)) {
            (true, true) => Some(Ordering::Equal),
            (true, false) => Some(Ordering::Greater),
            (false, true) => Some(Ordering::Less),
            (false, false) => None,
        }
    }
}

impl Epoch {
    /// The refs by which a record names the epoch its author knows.
    pub fn refs(&self) -> Vec<Relation> {
        refs_to(EPOCH, &self.heads)
    }
}

/// What a change does. Somebody removed and added in one change stays, with only what is added here.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Changes {
    pub adds: BTreeSet<String>,
    pub manages: BTreeSet<String>,
    pub removes: BTreeSet<String>,
}

impl Changes {
    /// The refs of this change to a group as it stood in `from`, or of a new group for `None`.
    pub fn refs(&self, from: Option<&Epoch>) -> Vec<Relation> {
        let knows = from.map_or_else(Vec::new, |e| refs_to(KNOWS, &e.heads));
        [knows, refs_to(ADDS, &self.adds), refs_to(MANAGES, &self.manages), refs_to(REMOVES, &self.removes)].concat()
    }
}

pub(crate) fn refs_to(role: &str, to: &BTreeSet<String>) -> Vec<Relation> {
    to.iter().map(|target| (role, target.as_str()).into()).collect()
}

/// One change, once everything it knew is here.
struct Change {
    id: String,
    group: usize,
    author: String,
    /// What it knew, and itself, by the order they were learned in.
    past: Bits,
    knew: BTreeSet<String>,
    does: Changes,
}

/// The part of a change that waits which is judged later.
#[derive(Clone)]
struct Head {
    id: String,
    author: String,
    refs: Vec<Relation>,
}

#[derive(Default)]
struct Known {
    changes: Vec<Change>,
    by_id: HashMap<String, usize>,
    /// Changes that can never count, and why. An id is the hash of its content, so none is judged twice.
    refused: HashMap<String, String>,
    /// Changes that wait for one they knew, by what they wait for.
    waiting: HashMap<String, Vec<Head>>,
}

type Trusts = dyn Fn(&str, &str) -> bool + Send + Sync;

/// The changes of membership that are known here, and the epochs they make. Read those held with `learn` when
/// the log is opened, and ask `may_write` in its door.
pub struct Groups {
    known: Mutex<Known>,
    trusts: Box<Trusts>,
}

impl Groups {
    /// Anyone can begin a group, so `trusts` says which ones may write here. It is asked with the group's id
    /// and the key that began it. Once yes, it must stay yes. The records of any other group wait.
    pub fn new(trusts: impl Fn(&str, &str) -> bool + Send + Sync + 'static) -> Groups {
        Groups { known: Mutex::default(), trusts: Box::new(trusts) }
    }

    /// Takes in changes in any order. One that waits for another counts once that one is here.
    pub fn learn<'r>(&self, records: impl IntoIterator<Item = &'r Record>) {
        let mut known = lock(&self.known);
        for r in records.into_iter().filter(|r| r.concept == MEMBERSHIP) {
            known.judge(head(r));
        }
    }

    /// What a door says of a record's author. A change of membership is judged and learned. Any other has to
    /// name its `epoch`, and its author has to belong as of then. `NotYet` while a change it names is not here.
    ///
    /// It does not say that the author still belongs: somebody who was removed can go on naming the old
    /// epoch. Whether such a record counts is for a seal ([`Seals`](crate::Seals)), or for the app to show.
    pub fn may_write(&self, r: &Record) -> Verdict {
        let mut known = lock(&self.known);
        if r.concept == MEMBERSHIP {
            return match known.judge(head(r)) {
                Verdict::Yes => self.trusted(&known, known.by_id[&r.id]),
                said => said,
            };
        }
        let names = targets(&r.refs, EPOCH);
        let Some(first) = names.first() else { return Verdict::No("it names no epoch".into()) };
        match known.union(&names) {
            Err(said) => said,
            Ok(past) if known.state(&past).0.contains(&r.author) => self.trusted(&known, known.by_id[first]),
            Ok(_) => Verdict::No("its author did not belong in the epoch it names".into()),
        }
    }

    /// What a door says of a record that only a manager may write, as a report that a key was stolen is. It names its `epoch`, and
    /// its author has to manage the group as of then.
    pub fn may_manage(&self, r: &Record) -> Verdict {
        let known = lock(&self.known);
        let names = targets(&r.refs, EPOCH);
        let Some(first) = names.first() else { return Verdict::No("it names no epoch".into()) };
        match known.union(&names) {
            Err(said) => said,
            Ok(past) if known.state(&past).1.contains(&r.author) => self.trusted(&known, known.by_id[first]),
            Ok(_) => Verdict::No("its author did not manage the group in the epoch it names".into()),
        }
    }

    /// The epoch of these changes and all they knew, or `None` while one of them is not here.
    pub fn epoch<'n>(&self, changes: impl IntoIterator<Item = &'n str>) -> Option<Epoch> {
        let known = lock(&self.known);
        let names: BTreeSet<String> = changes.into_iter().map(str::to_owned).collect();
        known.union(&names).ok().filter(|_| !names.is_empty()).map(|past| known.epoch(past))
    }

    /// The epoch of every change of a group that is known here, or `None` when it is not.
    pub fn now(&self, group: &str) -> Option<Epoch> {
        let known = lock(&self.known);
        let first = *known.by_id.get(group).filter(|at| known.changes[**at].group == **at)?;
        let all = known.changes.iter().enumerate().filter(|(_, c)| c.group == first);
        let past = all.fold(Bits::default(), |past, (at, _)| past.with(at));
        Some(known.epoch(past))
    }

    fn trusted(&self, known: &Known, at: usize) -> Verdict {
        let first = &known.changes[known.changes[at].group];
        if (self.trusts)(&first.id, &first.author) {
            Verdict::Yes
        } else {
            Verdict::NotYet
        }
    }
}

fn head(r: &Record) -> Head {
    Head { id: r.id.clone(), author: r.author.clone(), refs: r.refs.clone() }
}

pub(crate) fn targets(refs: &[Relation], role: &str) -> BTreeSet<String> {
    refs.iter().filter(|x| x.role == role).map(|x| x.target.clone()).collect()
}

impl Known {
    /// The changes named and all they knew, or what a door says when that cannot be told.
    fn union(&self, names: &BTreeSet<String>) -> Result<Bits, Verdict> {
        if let Some(id) = names.iter().find(|id| self.refused.contains_key(*id)) {
            return Err(Verdict::No(format!("it names {id}, which does not count")));
        }
        let found: Vec<&Change> = names.iter().filter_map(|id| Some(&self.changes[*self.by_id.get(id)?])).collect();
        if found.iter().any(|c| c.group != found[0].group) {
            return Err(Verdict::No("it names epochs of two groups".into()));
        }
        if found.len() < names.len() {
            return Err(Verdict::NotYet);
        }
        let mut past = Bits::default();
        found.iter().for_each(|c| past.join(&c.past));
        Ok(past)
    }

    fn judge(&mut self, r: Head) -> Verdict {
        let mut turn = vec![r];
        let mut said = None;
        // Those that waited for one that is judged come after it.
        while let Some(r) = turn.pop() {
            let one = self.judge_one(&r);
            if one != Verdict::NotYet {
                turn.extend(self.waiting.remove(&r.id).unwrap_or_default());
            }
            said.get_or_insert(one);
        }
        said.expect("one was judged")
    }

    fn judge_one(&mut self, r: &Head) -> Verdict {
        if self.by_id.contains_key(&r.id) {
            return Verdict::Yes;
        }
        if let Some(why) = self.refused.get(&r.id) {
            return Verdict::No(why.clone());
        }
        let said = self.weigh(r);
        match &said {
            Verdict::Yes => {}
            Verdict::No(why) => drop(self.refused.insert(r.id.clone(), why.clone())),
            Verdict::NotYet => {
                let missing = targets(&r.refs, KNOWS).into_iter().find(|id| !self.by_id.contains_key(id));
                // One that finds no room is asked about again when its tile is next pulled.
                if let Some(missing) = missing.filter(|_| self.waiting.len() < MOST_WAITING) {
                    let others = self.waiting.entry(missing).or_default();
                    if others.iter().all(|x| x.id != r.id) {
                        others.push(r.clone());
                    }
                }
            }
        }
        said
    }

    /// Judges a change on what it knew alone, so that every device says the same of it.
    fn weigh(&mut self, r: &Head) -> Verdict {
        let no = |why: &str| Verdict::No(why.into());
        let knew = targets(&r.refs, KNOWS);
        let mut does =
            Changes { adds: targets(&r.refs, ADDS), manages: targets(&r.refs, MANAGES), removes: targets(&r.refs, REMOVES) };
        let past = match self.union(&knew) {
            Ok(past) => past,
            Err(said) => return said,
        };
        let at = self.changes.len();
        let group = match knew.first() {
            None if !does.removes.is_empty() => return no("a new group has nobody to remove"),
            None => {
                does.manages.insert(r.author.clone());
                at
            }
            Some(one) => {
                let (members, managers) = self.state(&past);
                let leaves = does.adds.is_empty() && does.manages.is_empty() && does.removes.iter().eq([&r.author]);
                if !managers.contains(&r.author) && !(leaves && members.contains(&r.author)) {
                    return no("its author did not manage the group");
                }
                self.changes[self.by_id[one]].group
            }
        };
        let past = past.with(at);
        self.changes.push(Change { id: r.id.clone(), group, author: r.author.clone(), past: past.clone(), knew, does });
        if self.state(&past).1.is_empty() {
            self.changes.pop();
            return no("it would leave the group without a manager");
        }
        self.by_id.insert(r.id.clone(), at);
        Verdict::Yes
    }

    fn epoch(&self, past: Bits) -> Epoch {
        let all: Vec<&Change> = self.all(&past).map(|(_, c)| c).collect();
        let inner: BTreeSet<&String> = all.iter().flat_map(|c| &c.knew).collect();
        let heads = all.iter().map(|c| &c.id).filter(|id| !inner.contains(id)).cloned().collect();
        let (members, managers) = self.state(&past);
        Epoch { group: self.changes[all[0].group].id.clone(), members, managers, heads, past }
    }

    fn all<'k>(&'k self, past: &'k Bits) -> impl Iterator<Item = (usize, &'k Change)> {
        self.changes.iter().enumerate().filter(|(at, _)| past.has(*at))
    }

    /// The members and the managers.
    ///
    /// Whoever was added is in, unless a removal stands that the one who added them did not know. So of an
    /// adding and a removal made apart the removal wins, and somebody comes back by an adding that knew it.
    ///
    /// What a removed manager added without knowing of the removal does not count, and neither does what those
    /// they let in added. Their removals do count: apart from a seal nothing tells who was first, and a
    /// mistake here keeps somebody out and lets nobody in.
    fn state(&self, past: &Bits) -> (BTreeSet<String>, BTreeSet<String>) {
        let mut removals: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
        for (at, c) in self.all(past) {
            c.does.removes.iter().for_each(|who| removals.entry(who).or_default().push(at));
        }
        let of = |who: &str| removals.get(who).map_or(&[][..], Vec::as_slice);
        let stands = |who: &str, by: &Change, as_of: &dyn Fn(usize) -> bool| {
            of(who).iter().all(|x| !as_of(*x) || by.past.has(*x))
        };

        let mut counting: Vec<(usize, &Change)> = Vec::new();
        for (at, c) in self.all(past) {
            let apart = of(&c.author).iter().any(|x| !c.past.has(*x) && !self.changes[*x].past.has(at));
            let before = |x: usize| x != at && c.past.has(x);
            // Every change it knew was learned before it, so those that count are known by now.
            let allowed = at == c.group
                || counting.iter().any(|(by_at, by)| {
                    before(*by_at) && by.does.manages.contains(&c.author) && stands(&c.author, by, &before)
                });
            if !apart && allowed {
                counting.push((at, c));
            }
        }
        let (mut members, mut managers) = (BTreeSet::new(), BTreeSet::new());
        for (_, c) in counting {
            let take = |from: &BTreeSet<String>, into: &mut BTreeSet<String>| {
                into.extend(from.iter().filter(|who| stands(who, c, &|x| past.has(x))).cloned());
            };
            take(&c.does.manages, &mut managers);
            take(&c.does.manages, &mut members);
            take(&c.does.adds, &mut members);
        }
        (members, managers)
    }
}
