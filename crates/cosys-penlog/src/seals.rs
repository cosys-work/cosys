//! Which records count, by a signed list. A seal names the records that count and those that do not.
//! A later one extends earlier ones and lists only what is new, so seals are ordered by containment.
//!
//! A seal counts once more than half of its signers agreed to it, by a rule known ahead. What a seal says of a record is
//! never taken back, and what it does not name is not settled yet. No answer here comes from something not being held.
//!
//! These rules are provisional, and each has a test. [`Seals::with_rule`] adds one.
//!
//! `@cosys/penlog`'s `seals.ts` says what each role means and why, and both are held to `packages/penlog/vectors/seals.json`.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Mutex;

use crate::bits::Bits;
use crate::engine::lock;
use crate::log::Verdict;
use crate::members::{refs_to, targets};
use crate::record::{Record, Relation};

/// A signed list of records that count.
pub const SEAL: &str = "seal@1";
/// Says what its author saw, or which seal they agree to.
pub const STAMP: &str = "stamp@1";
/// Points at what is sealed: a group's id, or any name agreed ahead.
pub const OF: &str = "of";
/// Points at an earlier seal of the same.
pub const EXTENDS: &str = "extends";
/// Points at a record that counts.
pub const COUNTS: &str = "counts";
/// Points at a record that does not count.
pub const REFUSES: &str = "refuses";
/// On a stamp, points at a seal that its author agrees to, and so to all that it extends.
pub const AGREES: &str = "agrees";
/// On a stamp, points at a record that its author had seen by the stamp's time.
pub const SAW: &str = "saw";

/// Seals waited for at once. Anyone may name one that never comes.
const MOST_WAITING: usize = 1000;

/// Whose agreement makes a seal count: `need` of the keys in `among`, and more than half of them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Quorum(Enough);

/// Who has to have seen a record before leaving it out is held against a seal: `need` of the keys in `among`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Witnesses(Enough);

#[derive(Debug, Clone, PartialEq, Eq)]
struct Enough {
    among: BTreeSet<String>,
    need: usize,
}

/// Why so many of so many keys are no quorum.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuorumError {
    /// None are needed, or more than there are.
    Never { need: usize, among: usize },
    /// Half of the keys could agree without the other half, and two seals could then count that share no signer.
    NotMost { need: usize, among: usize },
}

impl std::fmt::Display for QuorumError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            QuorumError::Never { need, among } => write!(f, "{need} of {among} keys can never agree"),
            QuorumError::NotMost { need, among } => write!(f, "{need} of {among} signers is not more than half"),
        }
    }
}
impl std::error::Error for QuorumError {}

impl Enough {
    fn new(among: impl IntoIterator<Item = String>, need: usize) -> Result<Enough, QuorumError> {
        let among: BTreeSet<String> = among.into_iter().collect();
        if need == 0 || need > among.len() {
            return Err(QuorumError::Never { need, among: among.len() });
        }
        Ok(Enough { among, need })
    }
}

impl Quorum {
    /// Fails unless more than half of the keys are needed. A key given twice is one.
    pub fn new(among: impl IntoIterator<Item = String>, need: usize) -> Result<Quorum, QuorumError> {
        let enough = Enough::new(among, need)?;
        if need <= enough.among.len() / 2 {
            return Err(QuorumError::NotMost { need, among: enough.among.len() });
        }
        Ok(Quorum(enough))
    }
}

impl Witnesses {
    pub fn new(among: impl IntoIterator<Item = String>, need: usize) -> Result<Witnesses, QuorumError> {
        Enough::new(among, need).map(Witnesses)
    }
}

/// What seals say of a record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Said {
    Counts,
    Refused,
    /// Seals that count say both, which takes a signer who agreed to both.
    Contested,
}

/// What seals say together, and what a new one adds.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SealedList {
    /// The seals that no other of them extends: enough to name this, and what the next one extends.
    pub heads: BTreeSet<String>,
    pub counts: BTreeSet<String>,
    pub refuses: BTreeSet<String>,
}

impl SealedList {
    /// The refs of a seal of `of` that extends `heads`. List only what is new.
    pub fn refs(&self, of: &str) -> Vec<Relation> {
        let about = vec![(OF, of).into()];
        [about, refs_to(EXTENDS, &self.heads), refs_to(COUNTS, &self.counts), refs_to(REFUSES, &self.refuses)].concat()
    }
}

/// What a stamp says: its author has seen these records, and agrees to these seals.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Stamps {
    pub saw: BTreeSet<String>,
    pub agrees: BTreeSet<String>,
}

impl Stamps {
    /// The refs of a stamp about what is sealed as `of`.
    pub fn refs(&self, of: &str) -> Vec<Relation> {
        [vec![(OF, of).into()], refs_to(AGREES, &self.agrees), refs_to(SAW, &self.saw)].concat()
    }
}

/// A record that a seal says nothing of, though witnesses had seen it by the seal's own time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeftOut {
    pub record: String,
    /// The stamps that show it.
    pub stamps: BTreeSet<String>,
}

/// A seal as an added rule sees it.
#[derive(Debug, Clone)]
pub struct NewSeal<'s> {
    pub id: &'s str,
    pub of: &'s str,
    pub author: &'s str,
    pub stamp: i64,
    pub refs: &'s [Relation],
    pub counts: &'s BTreeSet<String>,
    pub refuses: &'s BTreeSet<String>,
    /// What the seals it extends say together.
    pub before: SealedList,
}

/// One seal, once everything it extends is here.
struct Seal {
    id: String,
    of: String,
    author: String,
    stamp: i64,
    /// What it extends, and itself, by the order they were learned in.
    past: Bits,
    list: SealedList,
}

/// The part of a seal that waits which is judged later.
#[derive(Clone)]
struct Head {
    id: String,
    author: String,
    stamp: i64,
    refs: Vec<Relation>,
}

/// A stamp's author and time.
type Seen = (String, i64);

#[derive(Default)]
struct Known {
    seals: Vec<Seal>,
    by_id: HashMap<String, usize>,
    /// Which seals name a record, on each side.
    counting: HashMap<String, Bits>,
    refusing: HashMap<String, Bits>,
    /// By what is sealed: who agreed to a seal, and the stamps on a record by their ids.
    agreed: HashMap<String, HashMap<String, BTreeSet<String>>>,
    seen: HashMap<String, BTreeMap<String, BTreeMap<String, Seen>>>,
    /// Seals that can never count, and why. An id is the hash of its content, so none is judged twice.
    refused: HashMap<String, String>,
    /// Seals that wait for one they extend, by what they wait for.
    waiting: HashMap<String, Vec<Head>>,
    /// The seals of each name that count, until something new is learned.
    standing: HashMap<String, Bits>,
}

type Rule = dyn Fn(&str) -> Option<Quorum> + Send + Sync;
type Added = (String, Box<dyn Fn(&NewSeal) -> Result<(), String> + Send + Sync>);

/// The seals that are known here, and what they settle. Read those held with `learn` when the log is opened, and
/// ask `may_write` in its door, beside the question who may write.
pub struct Seals {
    known: Mutex<Known>,
    rule: Box<Rule>,
    added: Vec<Added>,
}

impl Seals {
    /// Anyone can write a seal, so `rule` says whose agreement makes one count, for what is sealed. Once it is given it must stay: to change who signs, begin another name. `None` while
    /// nobody was agreed on.
    pub fn new(rule: impl Fn(&str) -> Option<Quorum> + Send + Sync + 'static) -> Seals {
        Seals { known: Mutex::default(), rule: Box::new(rule), added: Vec::new() }
    }

    /// Adds a rule of a library or an app. It is asked of each seal that the rules here let in, and can only refuse
    /// one more. `name` stands before its reason.
    ///
    /// It answers from the seal it is given and nothing else: no clock, no setting, no other record, and it must not
    /// ask these `Seals`. Then every device says the same in any order of arrival. Every device of a log needs the same
    /// rules. Refused seals are not kept, so give a new rule to a new name (`of`) and let older names be.
    #[must_use]
    pub fn with_rule(mut self, name: &str, judge: impl Fn(&NewSeal) -> Result<(), String> + Send + Sync + 'static) -> Seals {
        self.added.push((name.to_owned(), Box::new(judge)));
        self
    }

    /// Takes in seals and stamps in any order. A seal that waits for another counts once that one is here.
    pub fn learn<'r>(&self, records: impl IntoIterator<Item = &'r Record>) {
        for r in records {
            self.may_write(r);
        }
    }

    /// What a door says of a seal or a stamp, which it also learns. It lets any other record in. `NotYet` while
    /// a seal it extends is not here. That it is let in does not say that it counts.
    pub fn may_write(&self, r: &Record) -> Verdict {
        let mut known = lock(&self.known);
        match r.concept.as_str() {
            SEAL => known.judge(Head { id: r.id.clone(), author: r.author.clone(), stamp: r.stamp, refs: r.refs.clone() }, &self.added),
            STAMP => known.stamp(r),
            _ => Verdict::Yes,
        }
    }

    /// What the seals that count say of a record, or `None` while none of them names it. As more arrives, `None`
    /// can become an answer, and an answer can only become `Contested`.
    pub fn now(&self, of: &str, record: &str) -> Option<Said> {
        let mut known = lock(&self.known);
        let counting = self.counting(&mut known, of);
        known.said(&counting, record)
    }

    /// What one seal says of a record, with all it extends. It never changes. `None` too when the seal is not
    /// known here.
    pub fn as_of(&self, seal: &str, record: &str) -> Option<Said> {
        let known = lock(&self.known);
        known.said(&known.seal(seal)?.past, record)
    }

    /// What every seal that counts now says together.
    pub fn sealed(&self, of: &str) -> SealedList {
        let mut known = lock(&self.known);
        let counting = self.counting(&mut known, of);
        known.list(&counting)
    }

    /// What these seals say together. `None` when one is not known here, or is of something else.
    pub fn sealed_by<'n>(&self, of: &str, seals: impl IntoIterator<Item = &'n str>) -> Option<SealedList> {
        let known = lock(&self.known);
        let mut past = Bits::default();
        for id in seals {
            past.join(&known.seal(id).filter(|s| s.of == of)?.past);
        }
        Some(known.list(&past))
    }

    /// Whether a seal counts. Once it does, it always does.
    pub fn is_counting(&self, seal: &str) -> bool {
        let mut known = lock(&self.known);
        let Some(&at) = known.by_id.get(seal) else { return false };
        let of = known.seals[at].of.clone();
        self.counting(&mut known, &of).has(at)
    }

    /// Ask it before stamping a seal. The error names an earlier one that the key agreed to and that this one does
    /// not extend. Seal the two together instead.
    pub fn may_agree(&self, key: &str, seal: &str) -> Result<(), String> {
        let known = lock(&self.known);
        let s = known.seal(seal).ok_or("that seal is not known here")?;
        let other = known.signed_by(&s.of, key).find(|x| x.is_apart_from(s));
        other.map_or(Ok(()), |x| Err(format!("it agreed to {}, which this one does not extend", x.id)))
    }

    /// The signers who agreed to two seals that stand apart, with one such pair each. No later record takes it back.
    pub fn signed_apart(&self, of: &str) -> BTreeMap<String, [String; 2]> {
        let known = lock(&self.known);
        let signers = (self.rule)(of).map(|rule| rule.0.among).unwrap_or_default();
        let pair = |by: &str| {
            let own: Vec<&Seal> = known.signed_by(of, by).collect();
            let (a, b) = own.iter().find_map(|a| Some((a, own.iter().find(|b| a.id < b.id && a.is_apart_from(b))?)))?;
            Some([a.id.clone(), b.id.clone()])
        };
        signers.into_iter().filter_map(|by| pair(&by).map(|two| (by, two))).collect()
    }

    /// The records that a seal leaves out without saying so, though enough witnesses had stamped them before the time
    /// the seal itself gives. It needs only records that are there, so no later one takes it back. To leave a
    /// record out openly, a seal `refuses` it. Neither its author nor its signers are witnesses here.
    pub fn left_out(&self, seal: &str, Witnesses(witnesses): &Witnesses) -> Vec<LeftOut> {
        let known = lock(&self.known);
        let Some(s) = known.seal(seal) else { return Vec::new() };
        let Some(Quorum(rule)) = (self.rule)(&s.of) else { return Vec::new() };
        let is_witness = |by: &String| witnesses.among.contains(by) && *by != s.author && !rule.among.contains(by);
        let mut out = Vec::new();
        for (record, stamps) in known.seen.get(&s.of).into_iter().flatten() {
            if known.said(&s.past, record).is_some() {
                continue;
            }
            let shown = || stamps.iter().filter(|(_, (by, at))| is_witness(by) && *at < s.stamp);
            if shown().map(|(_, (by, _))| by).collect::<BTreeSet<_>>().len() >= witnesses.need {
                out.push(LeftOut { record: record.clone(), stamps: shown().map(|(id, _)| id.clone()).collect() });
            }
        }
        out
    }

    /// Whoever agrees to a seal agrees to all that it extends, so what counts is closed under `extends`.
    fn counting(&self, known: &mut Known, of: &str) -> Bits {
        if let Some(kept) = known.standing.get(of) {
            return kept.clone();
        }
        // Not kept, since a rule may still come.
        let Some(Quorum(rule)) = (self.rule)(of) else { return Bits::default() };
        let agreed: Vec<Bits> = rule.among.iter().map(|key| {
            let mut to = Bits::default();
            known.signed_by(of, key).for_each(|s| to.join(&s.past));
            to
        }).collect();
        let mut all = Bits::default();
        for (at, s) in known.seals.iter().enumerate() {
            if s.of == of && agreed.iter().filter(|to| to.has(at)).count() >= rule.need {
                all.add(at);
            }
        }
        known.standing.insert(of.to_owned(), all.clone());
        all
    }
}

impl Seal {
    fn is_apart_from(&self, other: &Seal) -> bool {
        !self.past.within(&other.past) && !other.past.within(&self.past)
    }
}

/// The one thing that a seal or a stamp is about.
fn only_of(refs: &[Relation]) -> Option<String> {
    let mut of = targets(refs, OF);
    of.pop_first().filter(|_| of.is_empty())
}

impl Known {
    fn seal(&self, id: &str) -> Option<&Seal> {
        self.by_id.get(id).map(|at| &self.seals[*at])
    }

    fn stamp(&mut self, r: &Record) -> Verdict {
        let Some(of) = only_of(&r.refs) else { return Verdict::No("a stamp says of one thing".into()) };
        let (saw, agrees) = (targets(&r.refs, SAW), targets(&r.refs, AGREES));
        if saw.is_empty() && agrees.is_empty() {
            return Verdict::No("a stamp names what its author saw or agrees to".into());
        }
        self.standing.remove(&of);
        let seen = self.seen.entry(of.clone()).or_default();
        for id in saw {
            seen.entry(id).or_default().insert(r.id.clone(), (r.author.clone(), r.stamp));
        }
        let agreed = self.agreed.entry(of).or_default();
        for id in agrees {
            agreed.entry(id).or_default().insert(r.author.clone());
        }
        Verdict::Yes
    }

    fn said(&self, past: &Bits, record: &str) -> Option<Said> {
        let on = |side: &HashMap<String, Bits>| side.get(record).is_some_and(|by| by.meets(past));
        match (on(&self.counting), on(&self.refusing)) {
            (true, true) => Some(Said::Contested),
            (true, false) => Some(Said::Counts),
            (false, true) => Some(Said::Refused),
            (false, false) => None,
        }
    }

    fn list(&self, past: &Bits) -> SealedList {
        let all = || self.seals.iter().enumerate().filter(|(at, _)| past.has(*at)).map(|(_, s)| s);
        let inner: BTreeSet<&String> = all().flat_map(|s| &s.list.heads).collect();
        SealedList {
            heads: all().map(|s| &s.id).filter(|id| !inner.contains(id)).cloned().collect(),
            counts: all().flat_map(|s| s.list.counts.iter().cloned()).collect(),
            refuses: all().flat_map(|s| s.list.refuses.iter().cloned()).collect(),
        }
    }

    /// The seals a key wrote or stamped.
    fn signed_by<'k>(&'k self, of: &'k str, key: &'k str) -> impl Iterator<Item = &'k Seal> {
        let agreed = self.agreed.get(of);
        let stamped = move |s: &Seal| agreed.and_then(|by| by.get(&s.id)).is_some_and(|by| by.contains(key));
        self.seals.iter().filter(move |s| s.of == of && (s.author == key || stamped(s)))
    }

    fn judge(&mut self, r: Head, added: &[Added]) -> Verdict {
        let mut turn = vec![r];
        let mut said = None;
        // Those that waited for one that is judged come after it.
        while let Some(r) = turn.pop() {
            let one = self.judge_one(&r, added);
            if one != Verdict::NotYet {
                turn.extend(self.waiting.remove(&r.id).unwrap_or_default());
            }
            said.get_or_insert(one);
        }
        said.expect("one was judged")
    }

    fn judge_one(&mut self, r: &Head, added: &[Added]) -> Verdict {
        if self.by_id.contains_key(&r.id) {
            return Verdict::Yes;
        }
        if let Some(why) = self.refused.get(&r.id) {
            return Verdict::No(why.clone());
        }
        let said = self.weigh(r, added);
        match &said {
            Verdict::Yes => {}
            Verdict::No(why) => drop(self.refused.insert(r.id.clone(), why.clone())),
            Verdict::NotYet => {
                let missing = targets(&r.refs, EXTENDS).into_iter().find(|id| !self.by_id.contains_key(id));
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

    /// Judges a seal on what it extends alone, so that every device says the same of it.
    fn weigh(&mut self, r: &Head, added: &[Added]) -> Verdict {
        let Some(of) = only_of(&r.refs) else { return Verdict::No("a seal says of one thing".into()) };
        let list = SealedList {
            heads: targets(&r.refs, EXTENDS),
            counts: targets(&r.refs, COUNTS),
            refuses: targets(&r.refs, REFUSES),
        };
        if let Some(id) = list.heads.iter().find(|id| self.refused.contains_key(*id)) {
            return Verdict::No(format!("it extends {id}, which does not count"));
        }
        let found: Vec<&Seal> = list.heads.iter().filter_map(|id| self.seal(id)).collect();
        if found.iter().any(|s| s.of != of) {
            return Verdict::No("it extends a seal of something else".into());
        }
        if found.len() < list.heads.len() {
            return Verdict::NotYet;
        }
        let mut past = Bits::default();
        found.iter().for_each(|s| past.join(&s.past));
        let first = found.first().map(|s| s.past.clone()).unwrap_or_default();
        let says = |id: &String, what: Said| self.said(&past, id) == Some(what);
        let joined = self.seals.iter().enumerate().filter(|(at, _)| past.has(*at) && !first.has(*at));
        let named: BTreeSet<&String> = joined.flat_map(|(_, s)| s.list.counts.iter().chain(&s.list.refuses)).collect();
        let both = (list.counts.iter().find(|id| list.refuses.contains(*id) || says(id, Said::Refused)))
            .or_else(|| list.refuses.iter().find(|id| says(id, Said::Counts)))
            .or_else(|| named.into_iter().find(|id| says(id, Said::Contested)));
        if let Some(id) = both {
            return Verdict::No(format!("it both counts and refuses {id}"));
        }
        if !added.is_empty() {
            let (counts, refuses, before) = (&list.counts, &list.refuses, self.list(&past));
            let seal = NewSeal { id: &r.id, of: &of, author: &r.author, stamp: r.stamp, refs: &r.refs, counts, refuses, before };
            for (name, judge) in added {
                if let Err(why) = judge(&seal) {
                    return Verdict::No(format!("{name}: {why}"));
                }
            }
        }
        let at = self.seals.len();
        for (named, side) in [(&list.counts, &mut self.counting), (&list.refuses, &mut self.refusing)] {
            named.iter().for_each(|id| side.entry(id.clone()).or_default().add(at));
        }
        self.standing.remove(&of);
        self.by_id.insert(r.id.clone(), at);
        self.seals.push(Seal { id: r.id.clone(), of, author: r.author.clone(), stamp: r.stamp, past: past.with(at), list });
        Verdict::Yes
    }
}
