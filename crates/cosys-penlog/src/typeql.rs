//! Questions in TypeQL over a log, without TypeDB. TypeDB's own parser reads the text, and what is
//! here plans it and answers it from [`Facts`], which a log is read into.
//!
//! A record is an instance of its concept, called by the concept's name: `note@1` and `note@2` are both
//! `note`. Its refs are its links, with their roles. What its body holds at the top is what it has: a list gives
//! each of its values, and an object inside is left out. `pen_id`, `pen_concept`, `pen_author`, `pen_stamp` and
//! `pen_entity` give the rest.
//!
//! `match`, `or`, `select`, `distinct` and functions, also ones that call themselves, only ask what grows with the
//! log, so their answers are settled. `not`, `reduce`, `sort`, `offset` and `limit` give answers as held. A question
//! that would write is refused, as is anything else of TypeQL that is not here, by name.
//!
//! ```
//! use cosys_penlog::{Facts, Record, Term, Types};
//!
//! let record = |id: &str, refs: serde_json::Value, body: serde_json::Value| {
//!     let whole = serde_json::json!({ "id": id, "concept": "step@1", "author": "a", "stamp": 1, "entity": "e", "refs": refs, "body": body });
//!     Record::from_json(&whole).unwrap()
//! };
//! let mut facts = Facts::new(Types::default());
//! facts.add(&record("1", serde_json::json!([]), serde_json::json!({ "name": "first" })), true);
//! facts.add(&record("2", serde_json::json!([{ "role": "after", "target": "1" }]), serde_json::json!({ "name": "second" })), true);
//!
//! let answer = facts.ask(r#"match $x isa step, links (after: $y); $y has name "first"; $x has name $n; select $n;"#, &[])?;
//! assert!(answer.settled);
//! assert_eq!(answer.rows, [[Term::Field("name".into(), "second".into())]]);
//! # Ok::<(), cosys_penlog::TypeqlError>(())
//! ```

use std::cell::{Cell, OnceCell, RefCell};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::rc::Rc;
use std::sync::Arc;

use typeql::common::token::{Comparator, Order, ReduceOperatorStat, ValueType};
use typeql::expression::{Expression, FunctionCall, FunctionName};
use typeql::pattern::Pattern;
use typeql::query::stage::reduce::Reducer;
use typeql::query::stage::{Operator, Stage as Parsed};
use typeql::query::QueryStructure;
use typeql::schema::definable::function::{Output, ReturnStatement};
use typeql::schema::definable::Function;
use typeql::statement::comparison::Comparison;
use typeql::statement::thing::isa::{IsaInstanceConstraint, IsaKind};
use typeql::statement::thing::{Constraint, HasValue, Head, Relation, RolePlayer};
use typeql::statement::type_::{ConstraintBase, LabelConstraint, Sub, SubKind};
use typeql::statement::{AssignmentPattern, Statement};
use typeql::type_::{NamedType, NamedTypeAny, TypeRef, TypeRefAny};
use typeql::value::{Literal, Sign, ValueLiteral};
use typeql::Variable;

use crate::columns::Columns;
use crate::log::{Content, Log, LogError, Scan};
use crate::record::Record;
use crate::signed::{ATTEST, COMMITMENT, KEY_MOVE, SIGNATURE};
use crate::views::View;

/// Why a question was not answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TypeqlError {
    /// It is not TypeQL. The parser says where.
    Syntax(String),
    /// It is TypeQL, and this part of it is not answered here.
    NotHere(String),
    /// It does not hold together, such as a value compared that nothing in it says anything of.
    Wrong(String),
}

impl std::fmt::Display for TypeqlError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TypeqlError::Syntax(why) => f.write_str(why),
            TypeqlError::NotHere(what) => write!(f, "{what} is not answered here"),
            TypeqlError::Wrong(why) => f.write_str(why),
        }
    }
}

impl std::error::Error for TypeqlError {}

type Asked<T> = Result<T, TypeqlError>;
fn not_here<T>(what: impl Into<String>) -> Asked<T> {
    Err(TypeqlError::NotHere(what.into()))
}
fn wrong<T>(why: impl Into<String>) -> Asked<T> {
    Err(TypeqlError::Wrong(why.into()))
}

/// A value in a body. Numbers are JSON's, so 1 and 1.0 are one number.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Value {
    Boolean(bool),
    Integer(i64),
    /// Its bits. A whole number that an `Integer` holds exactly is never one of these.
    Double(u64),
    Text(Arc<str>),
}

impl Value {
    fn double(x: f64) -> Value {
        if x.fract() == 0.0 && x.abs() < 9e15 {
            Value::Integer(x as i64)
        } else {
            Value::Double(x.to_bits())
        }
    }
    fn of(json: &serde_json::Value) -> Option<Value> {
        match json {
            serde_json::Value::Bool(x) => Some(Value::Boolean(*x)),
            serde_json::Value::Number(x) => Some(x.as_i64().map_or_else(|| Value::double(x.as_f64().unwrap_or(f64::MAX)), Value::Integer)),
            serde_json::Value::String(x) => Some(Value::Text(x.as_str().into())),
            _ => None,
        }
    }
    fn number(&self) -> Option<f64> {
        match self {
            Value::Integer(x) => Some(*x as f64),
            Value::Double(x) => Some(f64::from_bits(*x)),
            _ => None,
        }
    }
    /// How two compare, or `None` when they are not of one kind.
    fn against(&self, other: &Value) -> Option<Ordering> {
        match (self, other) {
            (Value::Boolean(a), Value::Boolean(b)) => Some(a.cmp(b)),
            (Value::Integer(a), Value::Integer(b)) => Some(a.cmp(b)),
            (Value::Text(a), Value::Text(b)) => Some(a.cmp(b)),
            _ => self.number()?.partial_cmp(&other.number()?),
        }
    }
    fn rank(&self) -> u8 {
        match self {
            Value::Boolean(_) => 0,
            Value::Integer(_) | Value::Double(_) => 1,
            Value::Text(_) => 2,
        }
    }
    pub fn to_json(&self) -> serde_json::Value {
        match self {
            Value::Boolean(x) => (*x).into(),
            Value::Integer(x) => (*x).into(),
            Value::Double(x) => f64::from_bits(*x).into(),
            Value::Text(x) => x.as_ref().into(),
        }
    }
}
impl Ord for Value {
    fn cmp(&self, other: &Value) -> Ordering {
        self.against(other).unwrap_or_else(|| self.rank().cmp(&other.rank()))
    }
}
impl PartialOrd for Value {
    fn partial_cmp(&self, other: &Value) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl From<&str> for Value {
    fn from(x: &str) -> Value {
        Value::Text(x.into())
    }
}
impl From<i64> for Value {
    fn from(x: i64) -> Value {
        Value::Integer(x)
    }
}
impl From<f64> for Value {
    fn from(x: f64) -> Value {
        Value::double(x)
    }
}
impl From<bool> for Value {
    fn from(x: bool) -> Value {
        Value::Boolean(x)
    }
}

/// What a variable stands for in an answer.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum Term {
    /// A record, by its id. One that is only named by another may not be held yet.
    Record(String),
    /// What a record has: the name and the value.
    Field(String, Value),
    /// What kind of record it is.
    Kind(String),
    /// A value that was given, counted or summed.
    Value(Value),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    /// The variables, in the order of each row.
    pub vars: Vec<String>,
    /// Sorted unless the question sorts them, so that two devices with the same records answer alike.
    pub rows: Vec<Vec<Term>>,
    /// Whether these rows stay true whatever comes, but for what came from a record that is redacted later. If
    /// not, a later record could take one back.
    pub settled: bool,
    /// Records that could not be read here and may have mattered.
    pub without: Vec<String>,
    /// Names in the question that nothing held here goes by: not written yet, or misspelt.
    pub unseen: Vec<String>,
}

/// Which kinds are kinds of others, such as `invoice` of `document`. The log does not say it: it comes from the
/// app's MACER model.
#[derive(Debug, Clone, Default)]
pub struct Types(BTreeMap<String, Vec<String>>);

impl Types {
    /// Says that every `kind` is an `of` too.
    pub fn sub(mut self, kind: &str, of: &str) -> Types {
        self.0.entry(of.to_owned()).or_default().push(kind.to_owned());
        self
    }
    /// A kind and all the kinds of it.
    fn under(&self, kind: &str) -> BTreeSet<String> {
        let mut out = BTreeSet::from([kind.to_owned()]);
        let mut next = vec![kind];
        while let Some(at) = next.pop() {
            for kind in self.0.get(at).into_iter().flatten() {
                if out.insert(kind.clone()) {
                    next.push(kind);
                }
            }
        }
        out
    }
}

/// A name's number.
type Sym = u32;
/// A record's number.
type At = u32;

struct Held {
    kind: Sym,
    links: Vec<(Sym, At)>,
    fields: Vec<(Sym, Value)>,
}

const ID: &str = "pen_id";
const ENTITY: &str = "pen_entity";
const OPEN_TO_ALL: [&str; 4] = [ID, "pen_concept", "pen_author", "pen_stamp"];

/// A log's records in memory, with what TypeQL asks after looked up by name and value. It holds what the open
/// records say, so it is as private as they are.
#[derive(Default)]
pub struct Facts {
    types: Types,
    names: Vec<String>,
    syms: HashMap<String, Sym>,
    ids: Vec<String>,
    at: HashMap<String, At>,
    /// `None` for one that others name and that is not held.
    held: Vec<Option<Held>>,
    named_by: Vec<Vec<(Sym, At)>>,
    kinds: HashMap<Sym, Vec<At>>,
    roles: HashMap<Sym, usize>,
    having: HashMap<Sym, HashMap<Value, Vec<At>>>,
    /// Records that are closed here, by each kind that they are or would give rows of.
    closed: BTreeSet<(String, Sym)>,
    /// The kinds that are views. How many rows a closed record would give is not known, so to ask which there are is to
    /// ask what it holds.
    views: BTreeSet<Sym>,
}

impl Facts {
    pub fn new(types: Types) -> Facts {
        Facts { types, ..Facts::default() }
    }

    /// Reads the whole log. Its own records of keys, signatures and commitments are left out.
    pub fn of(log: &Log, types: Types) -> Result<Facts, LogError> {
        Facts::seen_by(log, types, |_| true)
    }

    /// The log as somebody sees it who may read only what `may_read` allows. The rest is never taken in, so no question
    /// can reach it, and no answer tells of it. For one key, ask what PrismQL asks: whether that key may read the
    /// record's entity. A record that is closed here has no entity to ask by, and gives an empty one. Refs of a
    /// record that may be read stay, and can name one that may not.
    pub fn seen_by(log: &Log, types: Types, may_read: impl Fn(&Record) -> bool) -> Result<Facts, LogError> {
        let mut facts = Facts::new(types);
        for row in log.scan(&Scan::default())? {
            if ![KEY_MOVE, SIGNATURE, COMMITMENT, ATTEST].contains(&row.record.concept.as_str()) && may_read(&row.record) {
                facts.add(&row.record, row.content == Content::Open);
            }
        }
        Ok(facts)
    }

    /// Adds the rows of a view as a kind of their own, called `name`: each column is what a row has, and
    /// its `made-from` link names the record it comes from. So a question asks for points or cells, and not for how they
    /// are stored. `may_read` says of a row what it says of a record in [`Facts::seen_by`], by its author and its entity.
    pub fn add_view(&mut self, name: &str, columns: &Columns, view: &View, may_read: impl Fn(&Record) -> bool) {
        let kind = self.sym(name_of(name));
        self.views.insert(kind);
        for row in columns.rows(name, view) {
            if may_read(&row) {
                self.add(&row, true);
            }
        }
        for record in columns.closed(view) {
            if may_read(&record) {
                self.closed.insert((record.id, kind));
            }
        }
    }

    /// Adds one record. One that is not `open` gives its kind, its links and who wrote it when, and no more.
    pub fn add(&mut self, record: &Record, open: bool) {
        let at = self.number(&record.id);
        if self.held[at as usize].is_some() {
            return;
        }
        let kind = self.sym(name_of(&record.concept));
        self.kinds.entry(kind).or_default().push(at);
        let mut links: Vec<(Sym, At)> = record.refs.iter().map(|r| (self.sym(&r.role), self.number(&r.target))).collect();
        links.sort_unstable();
        links.dedup();
        for &(role, to) in &links {
            self.named_by[to as usize].push((role, at));
            *self.roles.entry(role).or_default() += 1;
        }
        let mut fields: Vec<(&str, Value)> =
            vec![("pen_concept", record.concept.as_str().into()), ("pen_author", record.author.as_str().into()), ("pen_stamp", record.stamp.into())];
        if open {
            fields.push((ENTITY, record.entity.as_str().into()));
            for (name, value) in record.body.as_object().into_iter().flatten() {
                // The names of the record's own parts are not a body's to give.
                if !name.starts_with("pen_") {
                    match value {
                        serde_json::Value::Array(all) => fields.extend(all.iter().filter_map(Value::of).map(|x| (name.as_str(), x))),
                        one => fields.extend(Value::of(one).map(|x| (name.as_str(), x))),
                    }
                }
            }
        } else {
            self.closed.insert((record.id.clone(), kind));
        }
        let mut fields: Vec<(Sym, Value)> = fields.into_iter().map(|(name, value)| (self.sym(name), value)).collect();
        fields.sort();
        fields.dedup();
        for (name, value) in &fields {
            self.having.entry(*name).or_default().entry(value.clone()).or_default().push(at);
        }
        self.held[at as usize] = Some(Held { kind, links, fields });
    }

    /// Answers a question. `given` holds what its `given` names, so that a value never has to be written into
    /// the text.
    pub fn ask(&self, question: &str, given: &[(&str, Value)]) -> Result<Answer, TypeqlError> {
        let query = typeql::parse_query(question).map_err(|e| TypeqlError::Syntax(e.to_string()))?;
        let QueryStructure::Pipeline(pipeline) = query.into_structure() else {
            return not_here("a question that changes the schema");
        };
        let mut asked = Asking::new(self);
        let functions: Vec<&Function> = pipeline.preambles.iter().map(|x| &x.function).collect();
        for (n, f) in functions.iter().enumerate() {
            let name = f.signature.ident.as_str_unchecked().to_owned();
            if asked.functions.insert(name.clone(), (n, f.signature.args.len(), returns(f))).is_some() {
                return wrong(format!("there are two functions called {name}"));
            }
        }
        let programs = functions.iter().map(|f| asked.function(f)).collect::<Asked<Vec<_>>>()?;
        let main = asked.main(&pipeline.stages, given)?;
        let used = used(&main, &programs)?;
        let all = || used.iter().map(|&n| &programs[n]).chain([&main]);

        let run = Run { facts: self, programs: &programs, tables: RefCell::default(), queue: RefCell::default(), turn: Cell::default(), inner: OnceCell::new() };
        let mut start = vec![None; main.slots];
        for (slot, value) in &main.given {
            start[*slot] = Some(Bound::Value(value.clone()));
        }
        let rows = run.program(&main, start, None);
        let sorted = main.stages.iter().any(|x| matches!(x, Stage::Sort(_)));
        let mut rows: Vec<Vec<Term>> = rows.iter().map(|row| row.iter().map(|x| self.term(x)).collect()).collect();
        if !sorted {
            rows.sort();
        }
        let mut without = BTreeSet::new();
        for kinds in all().flat_map(|p| &p.reads) {
            let may = self.closed.iter().filter(|(_, kind)| kinds.as_ref().is_none_or(|of| of.contains(kind)));
            without.extend(may.map(|(id, _)| id.clone()));
        }
        let settled = all().all(|p| p.settled);
        Ok(Answer {
            vars: main.out.iter().map(|&slot| main.names[&slot].clone()).collect(),
            rows,
            settled,
            without: without.into_iter().collect(),
            unseen: asked.unseen.into_iter().collect(),
        })
    }

    /// `ask` for a program in another language: `given` is an object of values, and the answer is what `typeqlOf` in
    /// `@cosys/prismql` reads. It is `{ vars, rows, settled, without, unseen }`, a record in a row being its id, or
    /// `{ refused }` with the reason.
    pub fn answer(&self, question: &str, given: &serde_json::Value) -> serde_json::Value {
        let answer = given_in(given).and_then(|given| self.ask(question, &given));
        let plain = |x: &Term| match x {
            Term::Record(x) | Term::Kind(x) => x.as_str().into(),
            Term::Field(_, x) | Term::Value(x) => x.to_json(),
        };
        match answer {
            Ok(Answer { vars, rows, settled, without, unseen }) => {
                let rows: Vec<Vec<serde_json::Value>> = rows.iter().map(|row| row.iter().map(plain).collect()).collect();
                serde_json::json!({ "vars": vars, "rows": rows, "settled": settled, "without": without, "unseen": unseen })
            }
            Err(why) => serde_json::json!({ "refused": why.to_string() }),
        }
    }

    fn sym(&mut self, name: &str) -> Sym {
        if let Some(&sym) = self.syms.get(name) {
            return sym;
        }
        let sym = self.names.len() as Sym;
        self.names.push(name.to_owned());
        self.syms.insert(name.to_owned(), sym);
        sym
    }
    fn number(&mut self, id: &str) -> At {
        if let Some(&at) = self.at.get(id) {
            return at;
        }
        let at = self.ids.len() as At;
        self.ids.push(id.to_owned());
        self.at.insert(id.to_owned(), at);
        self.held.push(None);
        self.named_by.push(Vec::new());
        at
    }
    fn get(&self, at: At) -> Option<&Held> {
        self.held[at as usize].as_ref()
    }
    fn count(&self, kinds: &[Sym]) -> usize {
        kinds.iter().map(|k| self.kinds.get(k).map_or(0, Vec::len)).sum()
    }
    fn term(&self, bound: &Bound) -> Term {
        match bound {
            Bound::Record(at) => Term::Record(self.ids[*at as usize].clone()),
            Bound::Field(Name::Id, value) => Term::Field(ID.to_owned(), value.clone()),
            Bound::Field(Name::Sym(name), value) => Term::Field(self.names[*name as usize].clone(), value.clone()),
            Bound::Kind(kind) => Term::Kind(self.names[*kind as usize].clone()),
            Bound::Value(value) => Term::Value(value.clone()),
            Bound::Link(_) => unreachable!("a link has no name to be asked by"),
        }
    }
}

/// The values that stand beside a question, by name.
fn given_in(given: &serde_json::Value) -> Asked<Vec<(&str, Value)>> {
    let Some(given) = given.as_object() else { return wrong("what is given is no object") };
    let one = |(name, x): (&'_ String, &'_ serde_json::Value)| Value::of(x).ok_or_else(|| TypeqlError::Wrong(format!("${name} is given no value")));
    given.iter().map(|x| Ok((x.0.as_str(), one(x)?))).collect()
}

/// A concept's name, without its version.
fn name_of(concept: &str) -> &str {
    concept.split_once('@').map_or(concept, |(name, _)| name)
}

// What a question becomes.

/// A record's id is not kept beside its fields, since the records are found by it already.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
enum Name {
    Id,
    Sym(Sym),
}
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Bound {
    Record(At),
    Field(Name, Value),
    Kind(Sym),
    Value(Value),
    /// Which of a record's links.
    Link(usize),
}
type Slot = usize;
type Row = Vec<Option<Bound>>;

#[derive(Debug, Clone)]
enum Operand {
    Slot(Slot),
    Value(Value),
}
#[derive(Debug, Clone, Copy)]
enum Test {
    Is(Ordering),
    Not(Ordering),
    Contains,
}

#[derive(Debug, Clone)]
enum Step {
    /// It is held, and is of one of these kinds.
    Isa(Slot, Vec<Sym>),
    /// It is held, and is of this kind exactly.
    IsaVar(Slot, Slot),
    /// A kind that is one of these.
    Among(Slot, Vec<Sym>),
    /// What a function takes: a record of one of these kinds, or a field of this name.
    Takes(Slot, Vec<Sym>, Option<Sym>),
    /// A record has a field, of this name or of any. `None` for a name that nothing goes by.
    Has { of: Slot, name: Option<Option<Name>>, value: Slot, equals: Vec<Operand> },
    /// A record names another. `apart`: the other links that the same statement asks for.
    Link { of: Slot, role: Option<Option<Sym>>, to: Slot, which: Slot, apart: Vec<Slot> },
    Same(Slot, Slot),
    Compare(Operand, Test, Operand),
    Not(Vec<Step>),
    /// The branches, each with the variables that are its own.
    Or(Vec<(Vec<Step>, Vec<Slot>)>),
    Call { function: usize, takes: Vec<Operand>, gives: Vec<Slot> },
}

#[derive(Debug, Clone, Copy)]
enum Sum {
    Count(Option<Slot>),
    Total(Slot),
    Mean(Slot),
    Least(Slot),
    Most(Slot),
}
enum Stage {
    Match(Vec<Step>, Vec<Slot>),
    Select(Vec<Slot>),
    Distinct,
    Sort(Vec<(Slot, bool)>),
    Offset(usize),
    Limit(usize),
    Reduce(Vec<(Slot, Sum)>, Vec<Slot>),
}

/// A question or a function, ready to be run.
struct Program {
    stages: Vec<Stage>,
    slots: usize,
    names: BTreeMap<Slot, String>,
    /// What it starts from: a function's arguments, which are its first slots, or what was given.
    given: Vec<(Slot, Value)>,
    out: Vec<Slot>,
    settled: bool,
    /// The kinds of the records whose content it reads, each time it does; `None` for any.
    reads: Vec<Option<Vec<Sym>>>,
    /// The functions it calls, and whether under a `not`.
    calls: Vec<(usize, bool)>,
    /// Whether each way through it makes one call at most.
    linear: bool,
}

fn returns(f: &Function) -> usize {
    match &f.signature.output {
        Output::Stream(x) => x.types.len(),
        Output::Single(x) => x.types.len(),
    }
}

/// The functions a question comes to call. One that waits for all of its own answers before it can give any has none.
fn used(main: &Program, programs: &[Program]) -> Asked<BTreeSet<usize>> {
    let reach = |from: &[(usize, bool)]| {
        let mut seen = BTreeSet::new();
        let mut next: Vec<usize> = from.iter().map(|x| x.0).collect();
        while let Some(n) = next.pop() {
            if seen.insert(n) {
                next.extend(programs[n].calls.iter().map(|x| x.0));
            }
        }
        seen
    };
    let used = reach(&main.calls);
    for &n in &used {
        for &(callee, under_not) in &programs[n].calls {
            if under_not && reach(&[(callee, false)]).contains(&n) {
                return wrong("a function cannot depend on `not` of itself");
            }
        }
    }
    Ok(used)
}

/// What a variable is known to be.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sort {
    Record,
    Field,
    Kind,
    Value,
}
impl Sort {
    fn called(self) -> &'static str {
        match self {
            Sort::Record => "a record",
            Sort::Field => "what a record has",
            Sort::Kind => "a kind",
            Sort::Value => "a value",
        }
    }
}

struct Asking<'f> {
    facts: &'f Facts,
    /// Number, what it takes and what it gives.
    functions: HashMap<String, (usize, usize, usize)>,
    unseen: BTreeSet<String>,
    slots: Vec<Option<Sort>>,
    named: HashMap<String, Slot>,
    settled: bool,
    reads: Vec<Option<Vec<Sym>>>,
    calls: Vec<(usize, bool)>,
}

impl<'f> Asking<'f> {
    fn new(facts: &'f Facts) -> Asking<'f> {
        Asking {
            facts,
            functions: HashMap::new(),
            unseen: BTreeSet::new(),
            slots: Vec::new(),
            named: HashMap::new(),
            settled: true,
            reads: Vec::new(),
            calls: Vec::new(),
        }
    }

    fn done(&mut self, stages: Vec<Stage>, given: Vec<(Slot, Value)>, out: Vec<Slot>) -> Program {
        let calls_of = |x: &Stage| if let Stage::Match(steps, _) = x { calls(steps) } else { 0 };
        Program {
            linear: stages.iter().map(calls_of).sum::<usize>() <= 1,
            stages,
            slots: std::mem::take(&mut self.slots).len(),
            names: std::mem::take(&mut self.named).into_iter().map(|(name, slot)| (slot, name)).collect(),
            given,
            out,
            settled: std::mem::replace(&mut self.settled, true),
            reads: std::mem::take(&mut self.reads),
            calls: std::mem::take(&mut self.calls),
        }
    }

    fn main(&mut self, stages: &[Parsed], given: &[(&str, Value)]) -> Asked<Program> {
        let mut start = Vec::new();
        let mut stages = stages;
        if let Some((Parsed::Given(x), rest)) = stages.split_first() {
            stages = rest;
            for argument in &x.variables {
                let name = argument.var.name().unwrap_or_default();
                let Some((_, value)) = given.iter().find(|(other, _)| *other == name) else {
                    return wrong(format!("${name} was not given"));
                };
                let NamedTypeAny::Simple(NamedType::BuiltinValueType(kind)) = &argument.type_ else {
                    return not_here(format!("`given ${name}: {}`: give a value, such as a record's pen_id, and look it up", argument.type_));
                };
                let fits = match kind.token {
                    ValueType::Boolean => matches!(value, Value::Boolean(_)),
                    ValueType::Integer => matches!(value, Value::Integer(_)),
                    ValueType::Double => value.number().is_some(),
                    ValueType::String => matches!(value, Value::Text(_)),
                    other => return not_here(format!("a {other}")),
                };
                if !fits {
                    return wrong(format!("${name} is not a {}", kind.token));
                }
                start.push((self.var(&argument.var, Some(Sort::Value))?, value.clone()));
            }
        }
        if let Some((extra, _)) = given.iter().find(|(name, _)| !start.iter().any(|(slot, _)| self.named.get(*name) == Some(slot))) {
            return wrong(format!("${extra} is given and the question does not ask for it"));
        }
        let mut now: Vec<Slot> = start.iter().map(|x| x.0).collect();
        let stages = self.stages(stages, &mut now)?;
        Ok(self.done(stages, start, now))
    }

    fn function(&mut self, f: &Function) -> Asked<Program> {
        let mut checks = Vec::new();
        let mut now = Vec::new();
        for argument in &f.signature.args {
            let NamedTypeAny::Simple(kind) = &argument.type_ else {
                return not_here(format!("`{}` as what a function takes", argument.type_));
            };
            match kind {
                NamedType::BuiltinValueType(_) => now.push(self.var(&argument.var, Some(Sort::Value))?),
                NamedType::Label(label) => {
                    let slot = self.var(&argument.var, None)?;
                    let label = label.ident.as_str_unchecked();
                    checks.push(Step::Takes(slot, self.under(label), self.facts.syms.get(label).copied()));
                    now.push(slot);
                }
            }
        }
        if now.iter().collect::<HashSet<_>>().len() < now.len() {
            return wrong(format!("{} takes one variable twice", f.signature.ident));
        }
        let ReturnStatement::Stream(back) = &f.block.return_stmt else {
            return not_here("a function that does not `return { .. }`");
        };
        if back.vars.len() != returns(f) {
            return wrong(format!("{} does not return what it says", f.signature.ident));
        }
        let allowed = |x: &Parsed| matches!(x, Parsed::Match(_) | Parsed::Operator(Operator::Select(_) | Operator::Distinct(_)));
        if !f.block.stages.iter().all(allowed) {
            return not_here("anything but `match`, `select` and `distinct` in a function");
        }
        let mut stages = vec![Stage::Match(checks, now.clone())];
        stages.extend(self.stages(&f.block.stages, &mut now)?);
        let out = back.vars.iter().map(|v| self.known(v, &now)).collect::<Asked<Vec<_>>>()?;
        Ok(self.done(stages, Vec::new(), out))
    }

    /// `now`: the variables that have a value, before and then after.
    fn stages(&mut self, stages: &[Parsed], now: &mut Vec<Slot>) -> Asked<Vec<Stage>> {
        let mut out = Vec::new();
        for stage in stages {
            out.push(match stage {
                Parsed::Match(x) => {
                    let mut steps = Vec::new();
                    self.patterns(&x.patterns, &mut steps, false)?;
                    self.note_reads(&steps, &HashMap::new());
                    let mut bound: BTreeSet<Slot> = now.iter().copied().collect();
                    let steps = self.plan(steps, &mut bound, &BTreeSet::new())?;
                    let named: BTreeSet<Slot> = self.named.values().copied().collect();
                    *now = bound.intersection(&named).copied().collect();
                    Stage::Match(steps, now.clone())
                }
                Parsed::Operator(Operator::Select(x)) => {
                    *now = x.variables.iter().map(|v| self.known(v, now)).collect::<Asked<_>>()?;
                    Stage::Select(now.clone())
                }
                Parsed::Operator(Operator::Distinct(_)) => Stage::Distinct,
                Parsed::Operator(Operator::Sort(x)) => {
                    let by = x.ordered_variables.iter().map(|v| Ok((self.known(&v.variable, now)?, v.ordering == Some(Order::Desc))));
                    Stage::Sort(by.collect::<Asked<_>>()?)
                }
                Parsed::Operator(Operator::Offset(x)) => Stage::Offset(whole(&x.offset.value)?),
                Parsed::Operator(Operator::Limit(x)) => Stage::Limit(whole(&x.limit.value)?),
                Parsed::Operator(Operator::Reduce(x)) => {
                    let mut sums = Vec::new();
                    for assign in &x.reduce_assignments {
                        let sum = match &assign.reducer {
                            Reducer::Count(x) => Sum::Count(x.variable.as_ref().map(|v| self.known(v, now)).transpose()?),
                            Reducer::Stat(x) => {
                                let of = self.known(&x.variable, now)?;
                                match x.reduce_operator {
                                    ReduceOperatorStat::Sum => Sum::Total(of),
                                    ReduceOperatorStat::Mean => Sum::Mean(of),
                                    ReduceOperatorStat::Min => Sum::Least(of),
                                    ReduceOperatorStat::Max => Sum::Most(of),
                                    other => return not_here(format!("`{other}`")),
                                }
                            }
                            Reducer::Collect(_) => return not_here("`list`"),
                        };
                        sums.push((assign.variable.clone(), sum));
                    }
                    let by = x.groupby.iter().flatten().map(|v| self.known(v, now)).collect::<Asked<Vec<_>>>()?;
                    let sums = sums.into_iter().map(|(v, sum)| Ok((self.var(&v, Some(Sort::Value))?, sum))).collect::<Asked<Vec<_>>>()?;
                    *now = by.iter().copied().chain(sums.iter().map(|x| x.0)).collect();
                    Stage::Reduce(sums, by)
                }
                Parsed::Operator(Operator::Require(_)) => return not_here("`require`"),
                Parsed::Fetch(_) => return not_here("`fetch`"),
                Parsed::Given(_) => return wrong("`given` comes first"),
                Parsed::Insert(_) | Parsed::Put(_) | Parsed::Update(_) | Parsed::Delete(_) => {
                    return not_here("a question that writes: a log is written with `append`, and it");
                }
            });
            self.settled &= matches!(out.last(), Some(Stage::Match(..) | Stage::Select(_) | Stage::Distinct));
        }
        Ok(out)
    }

    fn hidden(&mut self, sort: Option<Sort>) -> Slot {
        self.slots.push(sort);
        self.slots.len() - 1
    }
    fn var(&mut self, var: &Variable, sort: Option<Sort>) -> Asked<Slot> {
        let Some(name) = var.name() else {
            return Ok(self.hidden(sort));
        };
        if matches!(var, Variable::Named { optional: Some(_), .. }) {
            return not_here(format!("`{var}`"));
        }
        let slot = match self.named.get(name) {
            Some(&slot) => slot,
            None => {
                let slot = self.hidden(None);
                self.named.insert(name.to_owned(), slot);
                slot
            }
        };
        match (self.slots[slot], sort) {
            (Some(was), Some(now)) if was != now => {
                let hint = if matches!((was, now), (Sort::Field, Sort::Value) | (Sort::Value, Sort::Field)) { ": compare them with `==`" } else { "" };
                wrong(format!("${name} is {} and {}{hint}", was.called(), now.called()))
            }
            (None, Some(_)) => {
                self.slots[slot] = sort;
                Ok(slot)
            }
            _ => Ok(slot),
        }
    }
    /// A variable that has a value by now.
    fn known(&self, var: &Variable, now: &[Slot]) -> Asked<Slot> {
        match var.name().and_then(|name| self.named.get(name)) {
            Some(slot) if now.contains(slot) => Ok(*slot),
            _ => wrong(format!("nothing says what {var} is")),
        }
    }

    /// The kinds that are this one, as far as anything held here goes by them.
    fn under(&mut self, label: &str) -> Vec<Sym> {
        let kinds: Vec<Sym> = self.facts.types.under(label).iter().filter_map(|x| self.facts.syms.get(x)).copied().collect();
        if self.facts.count(&kinds) == 0 {
            self.unseen.insert(label.to_owned());
        }
        kinds
    }
    fn exactly(&mut self, label: &str) -> Vec<Sym> {
        let kinds: Vec<Sym> = self.facts.syms.get(label).copied().into_iter().collect();
        if self.facts.count(&kinds) == 0 {
            self.unseen.insert(label.to_owned());
        }
        kinds
    }

    fn patterns(&mut self, patterns: &[Pattern], out: &mut Vec<Step>, under_not: bool) -> Asked<()> {
        for pattern in patterns {
            match pattern {
                Pattern::Conjunction(x) => self.patterns(&x.patterns, out, under_not)?,
                Pattern::Negation(x) => {
                    let mut steps = Vec::new();
                    self.patterns(&x.patterns, &mut steps, true)?;
                    self.settled = false;
                    out.push(Step::Not(steps));
                }
                Pattern::Disjunction(x) => {
                    let mut branches = Vec::new();
                    for branch in &x.branches {
                        let mut steps = Vec::new();
                        self.patterns(branch, &mut steps, under_not)?;
                        branches.push((steps, Vec::new()));
                    }
                    out.push(Step::Or(branches));
                }
                Pattern::Optional(_) => return not_here("`try`"),
                Pattern::Statement(x) => self.statement(x, out, under_not)?,
            }
        }
        Ok(())
    }

    fn statement(&mut self, statement: &Statement, out: &mut Vec<Step>, under_not: bool) -> Asked<()> {
        match statement {
            Statement::Is(x) => {
                let (a, b) = (self.var(&x.lhs, None)?, self.var(&x.rhs, None)?);
                out.push(Step::Same(a, b));
            }
            Statement::Comparison(x) => {
                let left = self.operand(&x.lhs)?;
                self.compare(left, &x.comparison, out)?;
            }
            Statement::InIterable(x) => {
                let Expression::Function(call) = &x.rhs else {
                    return not_here(format!("`{x}`"));
                };
                self.call(call, &x.lhs, out, under_not)?;
            }
            Statement::Assignment(x) => match (&x.lhs, &x.rhs) {
                (AssignmentPattern::Variables(_), Expression::Function(call)) if matches!(call.name, FunctionName::Identifier(_)) => {
                    return wrong(format!("a function here returns many: write `in` for `=` in `{x}`"));
                }
                _ => return not_here(format!("`let` with `{}`", x.rhs)),
            },
            Statement::IsSet(x) => return not_here(format!("`{x}`")),
            Statement::Type(x) => {
                let (None, TypeRef::Variable(var)) = (&x.kind, &x.type_) else {
                    return not_here(format!("`{x}`"));
                };
                let slot = self.var(var, Some(Sort::Kind))?;
                for constraint in &x.constraints {
                    let kinds = match &constraint.base {
                        ConstraintBase::Label(LabelConstraint::Name(label)) => self.exactly(label.ident.as_str_unchecked()),
                        ConstraintBase::Sub(Sub { kind: SubKind::Transitive, supertype: TypeRef::Label(label), .. }) => {
                            self.under(label.ident.as_str_unchecked())
                        }
                        _ => return not_here(format!("`{constraint}`")),
                    };
                    out.push(Step::Among(slot, kinds));
                }
            }
            Statement::Thing(x) => {
                let of = match &x.head {
                    Head::Variable(var) => self.var(var, Some(Sort::Record))?,
                    Head::Relation(kind, relation) => {
                        let of = self.hidden(Some(Sort::Record));
                        if let Some(kind) = kind {
                            self.isa(of, kind, IsaKind::Subtype, out)?;
                        }
                        self.links(of, relation, out)?;
                        of
                    }
                };
                for constraint in &x.constraints {
                    match constraint {
                        Constraint::Isa(x) => {
                            self.isa(of, &x.type_, x.kind, out)?;
                            match &x.constraint {
                                None => {}
                                Some(IsaInstanceConstraint::Relation(relation)) => self.links(of, relation, out)?,
                                Some(_) => return not_here(format!("a value after `{} {}`: ask for it with `has`, and it", x.kind, x.type_)),
                            }
                        }
                        Constraint::Iid(_) => return not_here("`iid`: a record goes by its pen_id, and it"),
                        Constraint::Links(x) => self.links(of, &x.relation, out)?,
                        Constraint::Has(x) => {
                            let name = match &x.type_ {
                                None => None,
                                Some(TypeRefAny::Type(TypeRef::Label(label))) => {
                                    let label = label.ident.as_str_unchecked();
                                    if label == ID {
                                        Some(Some(Name::Id))
                                    } else {
                                        let sym = self.facts.syms.get(label).filter(|x| self.facts.having.contains_key(x));
                                        if sym.is_none() {
                                            self.unseen.insert(label.to_owned());
                                        }
                                        Some(sym.map(|x| Name::Sym(*x)))
                                    }
                                }
                                Some(other) => return not_here(format!("`has {other}`")),
                            };
                            let value = match &x.value {
                                HasValue::Variable(var) => self.var(var, Some(Sort::Field))?,
                                HasValue::Expression(to) => {
                                    let (value, to) = (self.hidden(Some(Sort::Field)), self.operand(to)?);
                                    out.push(Step::Compare(Operand::Slot(value), Test::Is(Ordering::Equal), to));
                                    value
                                }
                                HasValue::Comparison(comparison) => {
                                    let value = self.hidden(Some(Sort::Field));
                                    self.compare(Operand::Slot(value), comparison, out)?;
                                    value
                                }
                            };
                            out.push(Step::Has { of, name, value, equals: Vec::new() });
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn isa(&mut self, of: Slot, kind: &TypeRef, how: IsaKind, out: &mut Vec<Step>) -> Asked<()> {
        out.push(match (kind, how) {
            (TypeRef::Label(label), IsaKind::Subtype) => Step::Isa(of, self.under(label.ident.as_str_unchecked())),
            (TypeRef::Label(label), IsaKind::Exact) => Step::Isa(of, self.exactly(label.ident.as_str_unchecked())),
            (TypeRef::Variable(var), IsaKind::Exact) => Step::IsaVar(of, self.var(var, Some(Sort::Kind))?),
            (TypeRef::Variable(var), IsaKind::Subtype) => return not_here(format!("`isa {var}` (`isa! {var}` is)")),
            (TypeRef::Scoped(label), _) => return not_here(format!("`isa {label}`")),
        });
        Ok(())
    }

    fn links(&mut self, of: Slot, relation: &Relation, out: &mut Vec<Step>) -> Asked<()> {
        let all: Vec<Slot> = relation.role_players.iter().map(|_| self.hidden(None)).collect();
        for (player, &which) in relation.role_players.iter().zip(&all) {
            let (role, to) = match player {
                RolePlayer::Untyped(to) => (None, to),
                RolePlayer::Typed(TypeRefAny::Type(TypeRef::Label(role)), to) => {
                    let role = role.ident.as_str_unchecked();
                    let sym = self.facts.syms.get(role).filter(|x| self.facts.roles.contains_key(x)).copied();
                    if sym.is_none() {
                        self.unseen.insert(role.to_owned());
                    }
                    (Some(sym), to)
                }
                RolePlayer::Typed(..) => return not_here(format!("`{player}`")),
            };
            let to = self.var(to, Some(Sort::Record))?;
            out.push(Step::Link { of, role, to, which, apart: all.iter().copied().filter(|&x| x != which).collect() });
        }
        Ok(())
    }

    fn operand(&mut self, expression: &Expression) -> Asked<Operand> {
        match expression {
            Expression::Variable(var) => {
                let slot = self.var(var, None)?;
                match self.slots[slot] {
                    Some(sort @ (Sort::Record | Sort::Kind)) => wrong(format!("{var} is {}, and only values compare: `is` says that two are one", sort.called())),
                    _ => Ok(Operand::Slot(slot)),
                }
            }
            Expression::Value(x) => Ok(Operand::Value(literal(x)?)),
            Expression::Paren(x) => self.operand(&x.inner),
            other => not_here(format!("`{other}`")),
        }
    }

    fn compare(&mut self, left: Operand, comparison: &Comparison, out: &mut Vec<Step>) -> Asked<()> {
        let right = self.operand(&comparison.rhs)?;
        let test = match comparison.comparator {
            Comparator::Eq | Comparator::EqLegacy => Test::Is(Ordering::Equal),
            Comparator::Neq => Test::Not(Ordering::Equal),
            Comparator::Gt => Test::Is(Ordering::Greater),
            Comparator::Gte => Test::Not(Ordering::Less),
            Comparator::Lt => Test::Is(Ordering::Less),
            Comparator::Lte => Test::Not(Ordering::Greater),
            Comparator::Contains => Test::Contains,
            Comparator::Like => return not_here("`like`"),
        };
        out.push(Step::Compare(left, test, right));
        Ok(())
    }

    fn call(&mut self, call: &FunctionCall, gives: &[Variable], out: &mut Vec<Step>, under_not: bool) -> Asked<()> {
        let FunctionName::Identifier(name) = &call.name else {
            return not_here(format!("`{}`", call.name));
        };
        let name = name.as_str_unchecked();
        let Some(&(function, takes, returns)) = self.functions.get(name) else {
            return wrong(format!("there is no function called {name}"));
        };
        if (takes, returns) != (call.args.len(), gives.len()) {
            return wrong(format!("{name} takes {takes} and returns {returns}"));
        }
        let takes = call.args.iter().map(|x| match x {
            Expression::Variable(var) => Ok(Operand::Slot(self.var(var, None)?)),
            other => self.operand(other),
        });
        let takes = takes.collect::<Asked<_>>()?;
        let gives = gives.iter().map(|v| self.var(v, None)).collect::<Asked<_>>()?;
        self.calls.push((function, under_not));
        out.push(Step::Call { function, takes, gives });
        Ok(())
    }

    /// Notes which records' content these steps read. `outer`: what kinds the steps around them say each is of.
    fn note_reads(&mut self, steps: &[Step], outer: &HashMap<Slot, Vec<Sym>>) {
        let mut kinds = outer.clone();
        for step in steps {
            if let Step::Isa(of, one_of) = step {
                kinds.entry(*of).and_modify(|x| x.retain(|k| one_of.contains(k))).or_insert_with(|| one_of.clone());
            }
        }
        let open: Vec<Name> = OPEN_TO_ALL.iter().filter_map(|x| self.facts.syms.get(*x)).map(|x| Name::Sym(*x)).chain([Name::Id]).collect();
        let views: Vec<Sym> = self.facts.views.iter().copied().collect();
        for step in steps {
            match step {
                Step::Isa(_, one_of) => self.reads.push(Some(views.iter().filter(|x| one_of.contains(x)).copied().collect())),
                Step::IsaVar(of, _) | Step::Link { of, .. } if !kinds.contains_key(of) => self.reads.push(Some(views.clone())),
                Step::Has { of, name, .. } if !matches!(name, Some(Some(x)) if open.contains(x)) => self.reads.push(kinds.get(of).cloned()),
                Step::Has { of, .. } if !kinds.contains_key(of) => self.reads.push(Some(views.clone())),
                Step::Not(steps) => self.note_reads(steps, &kinds),
                Step::Or(branches) => branches.iter().for_each(|(steps, _)| self.note_reads(steps, &kinds)),
                _ => {}
            }
        }
    }

    // The order to go through the steps in.

    /// Puts steps in an order in which each finds what it needs, the narrowest first. `bound`: what has a value,
    /// before and then after. `around`: what the steps around these give a value at some point.
    fn plan(&self, steps: Vec<Step>, bound: &mut BTreeSet<Slot>, around: &BTreeSet<Slot>) -> Asked<Vec<Step>> {
        let mut seen = around.clone();
        seen.extend(bound.iter());
        seen.extend(steps.iter().flat_map(gives));
        // What a field is said to equal finds the records that have it.
        let equal: Vec<(Slot, Operand)> = steps
            .iter()
            .filter_map(|x| match x {
                Step::Compare(a, Test::Is(Ordering::Equal), b) => Some([(a, b), (b, a)]),
                _ => None,
            })
            .flatten()
            .filter_map(|(a, b)| if let Operand::Slot(slot) = a { Some((*slot, b.clone())) } else { None })
            .collect();
        let mut left = steps;
        for step in &mut left {
            if let Step::Has { value, equals, .. } = step {
                *equals = equal.iter().filter(|(slot, _)| slot == value).map(|(_, to)| to.clone()).collect();
            }
        }
        let mut out = Vec::new();
        while !left.is_empty() {
            let costs = left.iter().enumerate().filter_map(|(n, step)| Some((n, self.cost(step, bound, &seen)?)));
            let Some((n, _)) = costs.min_by(|a, b| a.1.total_cmp(&b.1)) else {
                let mut all = BTreeSet::new();
                left.iter().for_each(|x| slots(x, &mut all));
                let names = self.named.iter().filter(|(_, slot)| all.contains(slot) && !bound.contains(slot)).map(|(name, _)| format!("${name}"));
                let names: BTreeSet<String> = names.collect();
                return wrong(format!("nothing says what {} is", names.into_iter().collect::<Vec<_>>().join(" or ")));
            };
            let step = left.remove(n);
            let given = gives(&step);
            out.push(match step {
                Step::Not(steps) => Step::Not(self.plan(steps, &mut bound.clone(), &seen)?),
                Step::Or(branches) => Step::Or(
                    branches
                        .into_iter()
                        .map(|(steps, _)| {
                            let mut own = BTreeSet::new();
                            steps.iter().for_each(|x| slots(x, &mut own));
                            let steps = self.plan(steps, &mut bound.clone(), &seen)?;
                            Ok((steps, own.difference(&seen).copied().collect()))
                        })
                        .collect::<Asked<_>>()?,
                ),
                other => other,
            });
            bound.extend(given);
        }
        Ok(out)
    }

    /// About how many ways there are to go on from a step, or `None` when it needs something that comes later.
    fn cost(&self, step: &Step, bound: &BTreeSet<Slot>, seen: &BTreeSet<Slot>) -> Option<f64> {
        let facts = self.facts;
        let all = facts.ids.len() as f64;
        let has = |x: &Slot| bound.contains(x);
        let ready = |x: &Operand| match x {
            Operand::Slot(slot) => has(slot),
            Operand::Value(_) => true,
        };
        match step {
            Step::Isa(of, kinds) => Some(if has(of) { 0.1 } else { 1.0 + facts.count(kinds) as f64 }),
            Step::IsaVar(of, _) => Some(if has(of) { 0.1 } else { 1.0 + all }),
            Step::Among(kind, _) => has(kind).then_some(0.0),
            Step::Takes(..) => Some(0.0),
            Step::Has { of, name, value, equals } => Some(match name {
                _ if has(of) => 0.5,
                Some(Some(Name::Id)) => if has(value) || equals.iter().any(ready) { 1.0 } else { 1.0 + all },
                Some(None) => 0.0,
                Some(Some(Name::Sym(name))) => {
                    let values = &facts.having[name];
                    let least = equals.iter().filter_map(|x| if let Operand::Value(x) = x { Some(values.get(x).map_or(0, Vec::len)) } else { None }).min();
                    match least {
                        Some(n) => 1.0 + n as f64,
                        None if has(value) || equals.iter().any(ready) => 1.0 + all / values.len() as f64,
                        None => 2.0 + all,
                    }
                }
                None => 3.0 + 2.0 * all,
            }),
            Step::Link { of, role, to, .. } => Some(match role {
                Some(None) => 0.0,
                _ if has(of) => 1.0,
                _ if has(to) => 2.0,
                Some(Some(role)) => 2.0 + facts.roles.get(role).copied().unwrap_or(0) as f64,
                None => 3.0 + 2.0 * all,
            }),
            Step::Same(a, b) => (has(a) || has(b)).then_some(0.0),
            Step::Compare(a, _, b) => (ready(a) && ready(b)).then_some(0.0),
            Step::Not(steps) => {
                let mut needs = BTreeSet::new();
                steps.iter().for_each(|x| slots(x, &mut needs));
                (needs.intersection(seen).all(has) && self.plan(steps.clone(), &mut bound.clone(), seen).is_ok()).then_some(0.2)
            }
            Step::Or(branches) => {
                let mut sum = 1.0;
                for (steps, _) in branches {
                    let mut now = bound.clone();
                    let steps = self.plan(steps.clone(), &mut now, seen).ok()?;
                    sum += steps.first().and_then(|x| self.cost(x, bound, seen)).unwrap_or(0.0);
                }
                Some(sum)
            }
            Step::Call { takes, .. } => takes.iter().all(ready).then_some(3.0),
        }
    }
}

/// The variables that a step is sure to give a value.
fn gives(step: &Step) -> BTreeSet<Slot> {
    match step {
        Step::Isa(of, _) | Step::Takes(of, ..) => [*of].into(),
        Step::IsaVar(of, kind) => [*of, *kind].into(),
        Step::Has { of, value, .. } => [*of, *value].into(),
        Step::Link { of, to, which, .. } => [*of, *to, *which].into(),
        Step::Same(a, b) => [*a, *b].into(),
        Step::Call { gives, .. } => gives.iter().copied().collect(),
        Step::Among(..) | Step::Compare(..) | Step::Not(_) => BTreeSet::new(),
        Step::Or(branches) => {
            let each = branches.iter().map(|(steps, _)| steps.iter().flat_map(gives).collect::<BTreeSet<_>>());
            each.reduce(|a, b| a.intersection(&b).copied().collect()).unwrap_or_default()
        }
    }
}
/// Every variable in a step.
fn slots(step: &Step, out: &mut BTreeSet<Slot>) {
    let mut operand = |x: &Operand| {
        if let Operand::Slot(slot) = x {
            out.insert(*slot);
        }
    };
    match step {
        Step::Compare(a, _, b) => [a, b].into_iter().for_each(operand),
        Step::Call { takes, .. } => {
            takes.iter().for_each(&mut operand);
            out.extend(gives(step));
        }
        Step::Among(kind, _) => _ = out.insert(*kind),
        Step::Not(steps) => steps.iter().for_each(|x| slots(x, out)),
        Step::Or(branches) => branches.iter().flat_map(|x| &x.0).for_each(|x| slots(x, out)),
        other => out.extend(gives(other)),
    }
}

/// The most calls on one way through these steps. One under a `not` is not among them, since it is known whole.
fn calls(steps: &[Step]) -> usize {
    let each = steps.iter().map(|step| match step {
        Step::Call { .. } => 1,
        Step::Or(branches) => branches.iter().map(|x| calls(&x.0)).max().unwrap_or(0),
        _ => 0,
    });
    each.sum()
}

fn whole(text: &str) -> Asked<usize> {
    text.parse().or_else(|_| wrong(format!("{text} is too large")))
}
fn literal(x: &Literal) -> Asked<Value> {
    let signed = |sign: &Option<Sign>, digits: &str| format!("{}{digits}", if *sign == Some(Sign::Minus) { "-" } else { "" });
    match &x.inner {
        ValueLiteral::Boolean(x) => Ok(Value::Boolean(x.value == "true")),
        ValueLiteral::Integer(x) => signed(&x.sign, &x.integral).parse().map(Value::Integer).or_else(|_| wrong(format!("{x} is too large"))),
        ValueLiteral::Double(x) => signed(&x.sign, &x.double).parse().map(Value::double).or_else(|_| wrong(format!("{x} is not a number"))),
        ValueLiteral::String(x) => x.unescape().map(|x| x.as_str().into()).map_err(|e| TypeqlError::Syntax(e.to_string())),
        other => not_here(format!("`{other}`: a body holds JSON, and such a value")),
    }
}

// Answering.

type Key = (usize, Vec<Bound>);
#[derive(Default)]
struct Table {
    /// Whether the call has been run.
    run: bool,
    rows: Vec<Rc<Vec<Bound>>>,
    has: HashSet<Rc<Vec<Bound>>>,
    /// The calls that read this one, to be run again when it grows, and how much of it each has read.
    readers: HashMap<Key, Read>,
}
#[derive(Default)]
struct Read {
    /// The number of the run that this is of.
    run: usize,
    /// How many rows there were for the run before it, and for this one.
    before: usize,
    now: usize,
}

/// One go at a question. Each call of a function, with what it was given, has a table of what it has returned so
/// far. A call that reads a table is run again whenever that table grows, until none does. Nothing is taken
/// out of a table, so it ends, and it ends the same whatever is run first. Where each way through a function
/// makes one call at most, running it again goes only through the rows that are new.
struct Run<'r> {
    facts: &'r Facts,
    programs: &'r [Program],
    tables: RefCell<HashMap<Key, Table>>,
    queue: RefCell<VecDeque<Key>>,
    /// The number of this run of a function, and whether it goes only through new rows.
    turn: Cell<(usize, bool)>,
    /// For what is under a `not` in a function, which has to be known whole while other tables still grow.
    inner: OnceCell<Box<Run<'r>>>,
}

/// Given each way to go on. It answers whether that is enough.
type Next<'n> = &'n mut dyn FnMut(&mut Row) -> bool;

impl<'r> Run<'r> {
    /// `reader`: the call that this is run for.
    fn program(&self, program: &Program, start: Row, reader: Option<&Key>) -> Vec<Vec<Bound>> {
        let mut rows = vec![start];
        for stage in &program.stages {
            match stage {
                Stage::Match(steps, out) => {
                    let mut found = Vec::new();
                    for mut row in rows {
                        let mut has = HashSet::new();
                        self.go(steps, &mut row, reader, &mut |row| {
                            let kept: Vec<Option<Bound>> = out.iter().map(|&slot| row[slot].clone()).collect();
                            if !has.contains(&kept) {
                                has.insert(kept);
                            }
                            false
                        });
                        found.extend(has.into_iter().map(|kept| {
                            let mut row = vec![None; program.slots];
                            for (&slot, value) in out.iter().zip(kept) {
                                row[slot] = value;
                            }
                            row
                        }));
                    }
                    rows = found;
                }
                Stage::Select(keep) => {
                    for row in &mut rows {
                        for (slot, value) in row.iter_mut().enumerate() {
                            if !keep.contains(&slot) {
                                *value = None;
                            }
                        }
                    }
                }
                Stage::Distinct => {
                    let mut has = HashSet::new();
                    rows.retain(|row| has.insert(row.clone()));
                }
                Stage::Sort(by) => {
                    rows.sort_by(|a, b| {
                        let each = by.iter().map(|&(slot, down)| {
                            let order = self.order(&a[slot], &b[slot]);
                            if down { order.reverse() } else { order }
                        });
                        // Rows that are equal so far come in one order everywhere.
                        each.chain((0..a.len()).map(|slot| self.order(&a[slot], &b[slot]))).find(|x| x.is_ne()).unwrap_or(Ordering::Equal)
                    });
                }
                Stage::Offset(n) => {
                    self.settle_order(program, &mut rows);
                    rows.drain(..(*n).min(rows.len()));
                }
                Stage::Limit(n) => {
                    self.settle_order(program, &mut rows);
                    rows.truncate(*n);
                }
                Stage::Reduce(sums, by) => rows = self.reduce(sums, by, rows, program.slots),
            }
        }
        rows.iter().map(|row| program.out.iter().filter_map(|&slot| row[slot].clone()).collect()).collect()
    }

    /// Without a `sort`, the first few are the first by what they hold, so that every device cuts alike.
    fn settle_order(&self, program: &Program, rows: &mut [Row]) {
        if !program.stages.iter().any(|x| matches!(x, Stage::Sort(_))) {
            rows.sort_by(|a, b| (0..a.len()).map(|slot| self.order(&a[slot], &b[slot])).find(|x| x.is_ne()).unwrap_or(Ordering::Equal));
        }
    }
    fn order(&self, a: &Option<Bound>, b: &Option<Bound>) -> Ordering {
        match (a, b) {
            // Two fields sort by value first, whatever they are called.
            (Some(Bound::Field(m, a)), Some(Bound::Field(n, b))) if m == n => a.cmp(b),
            _ => a.as_ref().map(|x| self.facts.term(x)).cmp(&b.as_ref().map(|x| self.facts.term(x))),
        }
    }

    fn reduce(&self, sums: &[(Slot, Sum)], by: &[Slot], rows: Vec<Row>, slots: usize) -> Vec<Row> {
        let mut groups: HashMap<Vec<Option<Bound>>, Vec<Row>> = HashMap::new();
        if by.is_empty() {
            groups.insert(Vec::new(), Vec::new());
        }
        for row in rows {
            groups.entry(by.iter().map(|&slot| row[slot].clone()).collect()).or_default().push(row);
        }
        let mut out = Vec::new();
        for (group, rows) in groups {
            let mut row: Row = vec![None; slots];
            for (&slot, value) in by.iter().zip(group) {
                row[slot] = value;
            }
            let mut whole = true;
            for &(slot, sum) in sums {
                let values = |of: Slot| rows.iter().filter_map(move |x| value(x[of].as_ref()?));
                let total = |of: Slot| {
                    let whole = values(of).try_fold(0i64, |sum, x| if let Value::Integer(x) = x { sum.checked_add(*x) } else { None });
                    whole.map_or_else(|| Value::double(values(of).filter_map(Value::number).sum()), Value::Integer)
                };
                let result = match sum {
                    Sum::Count(None) => Some(Value::Integer(rows.len() as i64)),
                    Sum::Count(Some(of)) => Some(Value::Integer(rows.iter().filter(|x| x[of].is_some()).count() as i64)),
                    Sum::Total(of) => Some(total(of)),
                    Sum::Mean(of) => {
                        let n = values(of).filter_map(Value::number).count();
                        (n > 0).then(|| Value::double(total(of).number().unwrap_or(0.0) / n as f64))
                    }
                    Sum::Least(of) => values(of).min().cloned(),
                    Sum::Most(of) => values(of).max().cloned(),
                };
                whole &= result.is_some();
                row[slot] = result.map(Bound::Value);
            }
            // The least of nothing is nothing.
            if whole {
                out.push(row);
            }
        }
        out
    }

    fn go(&self, steps: &[Step], row: &mut Row, reader: Option<&Key>, next: Next<'_>) -> bool {
        let Some((step, rest)) = steps.split_first() else {
            return next(row);
        };
        let facts = self.facts;
        /// Goes on with a variable at this value, unless it has another.
        macro_rules! with {
            ($slot:expr, $value:expr, $row:ident => $then:expr) => {{
                let (slot, value): (Slot, Bound) = ($slot, $value);
                match &$row[slot] {
                    Some(was) => *was == value && $then,
                    None => {
                        $row[slot] = Some(value);
                        let enough = $then;
                        $row[slot] = None;
                        enough
                    }
                }
            }};
        }
        match step {
            Step::Isa(of, kinds) => match row[*of] {
                Some(Bound::Record(at)) => facts.get(at).is_some_and(|x| kinds.contains(&x.kind)) && self.go(rest, row, reader, next),
                Some(_) => false,
                None => {
                    let found = kinds.iter().filter_map(|x| facts.kinds.get(x)).flatten();
                    found.into_iter().any(|&at| with!(*of, Bound::Record(at), row => self.go(rest, row, reader, next)))
                }
            },
            Step::IsaVar(of, kind) => {
                let mut one = |at: At, row: &mut Row| {
                    facts.get(at).is_some_and(|x| with!(*of, Bound::Record(at), row => with!(*kind, Bound::Kind(x.kind), row => self.go(rest, row, reader, next))))
                };
                match row[*of] {
                    Some(Bound::Record(at)) => one(at, row),
                    Some(_) => false,
                    None => (0..facts.ids.len() as At).any(|at| one(at, row)),
                }
            }
            Step::Among(kind, kinds) => matches!(&row[*kind], Some(Bound::Kind(x)) if kinds.contains(x)) && self.go(rest, row, reader, next),
            Step::Takes(slot, kinds, name) => {
                let fits = match &row[*slot] {
                    Some(Bound::Record(at)) => facts.get(*at).is_some_and(|x| kinds.contains(&x.kind)),
                    Some(Bound::Field(Name::Sym(x), _)) => Some(*x) == *name,
                    _ => false,
                };
                fits && self.go(rest, row, reader, next)
            }
            Step::Has { of, name, value: slot, equals } => {
                let mut one = |at: At, name: Name, x: &Value, row: &mut Row| {
                    with!(*of, Bound::Record(at), row => with!(*slot, Bound::Field(name, x.clone()), row => self.go(rest, row, reader, next)))
                };
                let Some(name) = name else {
                    let mut of_one = |at: At, row: &mut Row| {
                        facts.get(at).is_some_and(|x| x.fields.iter().filter(|x| !facts.names[x.0 as usize].starts_with("pen_")).any(|(name, x)| one(at, Name::Sym(*name), x, row)))
                    };
                    return match row[*of] {
                        Some(Bound::Record(at)) => of_one(at, row),
                        Some(_) => false,
                        None => (0..facts.ids.len() as At).any(|at| of_one(at, row)),
                    };
                };
                let Some(name) = *name else {
                    return false;
                };
                let sought = match &row[*slot] {
                    Some(Bound::Field(of, x)) => {
                        if *of != name {
                            return false;
                        }
                        Some(x.clone())
                    }
                    Some(_) => return false,
                    None => equals.iter().find_map(|x| operand(x, row)).cloned(),
                };
                match (name, &row[*of]) {
                    (_, Some(Bound::Record(at))) => {
                        let at = *at;
                        let Some(held) = facts.get(at) else {
                            return false;
                        };
                        match name {
                            Name::Id => one(at, name, &facts.ids[at as usize].as_str().into(), row),
                            Name::Sym(sym) => {
                                let from = held.fields.partition_point(|x| x.0 < sym);
                                held.fields[from..].iter().take_while(|x| x.0 == sym).any(|(_, x)| one(at, name, x, row))
                            }
                        }
                    }
                    (_, Some(_)) => false,
                    (Name::Id, None) => match sought {
                        Some(Value::Text(id)) => facts.at.get(id.as_ref()).is_some_and(|&at| facts.get(at).is_some() && one(at, name, &Value::Text(id), row)),
                        Some(_) => false,
                        None => (0..facts.ids.len() as At).any(|at| facts.get(at).is_some() && one(at, name, &facts.ids[at as usize].as_str().into(), row)),
                    },
                    (Name::Sym(sym), None) => {
                        let values = &facts.having[&sym];
                        match sought {
                            Some(x) => values.get(&x).into_iter().flatten().any(|&at| one(at, name, &x, row)),
                            None => values.iter().any(|(x, all)| all.iter().any(|&at| one(at, name, x, row))),
                        }
                    }
                }
            }
            Step::Link { of, role, to, which, apart } => {
                let role = match role {
                    None => None,
                    Some(Some(role)) => Some(*role),
                    Some(None) => return false,
                };
                let fits = |x: Sym| role.is_none_or(|role| role == x);
                let mut from = |at: At, row: &mut Row| {
                    let Some(held) = facts.get(at) else {
                        return false;
                    };
                    held.links.iter().enumerate().any(|(n, &(role, target))| {
                        fits(role)
                            && !apart.iter().any(|&x| row[x] == Some(Bound::Link(n)))
                            && with!(*of, Bound::Record(at), row => with!(*to, Bound::Record(target), row => with!(*which, Bound::Link(n), row => self.go(rest, row, reader, next))))
                    })
                };
                match (&row[*of], &row[*to]) {
                    (Some(Bound::Record(at)), _) => from(*at, row),
                    (None, Some(Bound::Record(target))) => {
                        // Once each, though one may name it in two roles.
                        let all: BTreeSet<At> = facts.named_by[*target as usize].iter().filter(|x| fits(x.0)).map(|x| x.1).collect();
                        all.into_iter().any(|at| from(at, row))
                    }
                    (None, None) => (0..facts.ids.len() as At).any(|at| from(at, row)),
                    _ => false,
                }
            }
            Step::Same(a, b) => match (row[*a].clone(), row[*b].clone()) {
                (Some(x), _) => with!(*b, x, row => self.go(rest, row, reader, next)),
                (None, Some(x)) => with!(*a, x, row => self.go(rest, row, reader, next)),
                (None, None) => false,
            },
            Step::Compare(a, test, b) => {
                let holds = match (operand(a, row), operand(b, row)) {
                    (Some(a), Some(b)) => match test {
                        Test::Is(order) => a.against(b) == Some(*order),
                        Test::Not(order) => a.against(b).is_some_and(|x| x != *order),
                        Test::Contains => matches!((a, b), (Value::Text(a), Value::Text(b)) if a.contains(b.as_ref())),
                    },
                    _ => false,
                };
                holds && self.go(rest, row, reader, next)
            }
            Step::Not(steps) => {
                let found = match reader {
                    None => self.go(steps, row, None, &mut |_| true),
                    Some(_) => self.inner().go(steps, row, None, &mut |_| true),
                };
                !found && self.go(rest, row, reader, next)
            }
            // One that makes no call beside one that does gave all it gives the first time.
            Step::Or(branches) => branches.iter().filter(|x| !self.turn.get().1 || calls(&x.0) > 0 || branches.iter().all(|x| calls(&x.0) == 0)).any(|(steps, own)| {
                self.go(steps, row, reader, &mut |row| {
                    let kept: Vec<Option<Bound>> = own.iter().map(|&slot| row[slot].take()).collect();
                    let enough = self.go(rest, row, reader, next);
                    for (&slot, value) in own.iter().zip(kept) {
                        row[slot] = value;
                    }
                    enough
                })
            }),
            Step::Call { function, takes, gives } => {
                let takes = takes.iter().map(|x| match x {
                    Operand::Slot(slot) => row[*slot].clone(),
                    Operand::Value(x) => Some(Bound::Value(x.clone())),
                });
                let Some(takes) = takes.collect::<Option<Vec<_>>>() else {
                    return false;
                };
                for given in self.call((*function, takes), reader) {
                    // Each variable that this gives a value, to take it back after.
                    let mut set = Vec::new();
                    let fits = gives.iter().zip(given.iter()).all(|(&slot, x)| match &row[slot] {
                        Some(was) => was == x,
                        None => {
                            row[slot] = Some(x.clone());
                            set.push(slot);
                            true
                        }
                    });
                    let enough = fits && self.go(rest, row, reader, next);
                    set.into_iter().for_each(|slot| row[slot] = None);
                    if enough {
                        return true;
                    }
                }
                false
            }
        }
    }

    fn inner(&self) -> &Run<'r> {
        self.inner.get_or_init(|| {
            Box::new(Run { facts: self.facts, programs: self.programs, tables: RefCell::default(), queue: RefCell::default(), turn: Cell::default(), inner: OnceCell::new() })
        })
    }

    /// What a call returns: all of it, or for another call what there is so far.
    fn call(&self, key: Key, reader: Option<&Key>) -> Vec<Rc<Vec<Bound>>> {
        {
            let mut tables = self.tables.borrow_mut();
            let table = tables.entry(key.clone()).or_insert_with(|| {
                self.queue.borrow_mut().push_back(key.clone());
                Table::default()
            });
            if let Some(reader) = reader {
                if !table.readers.contains_key(reader) {
                    table.readers.insert(reader.clone(), Read::default());
                }
                let read = table.readers.get_mut(reader).expect("it is there by now");
                let (run, only_new) = self.turn.get();
                if read.run != run {
                    *read = Read { run, before: read.now, now: table.rows.len() };
                }
                return table.rows[if only_new { read.before } else { 0 }..].to_vec();
            }
        }
        loop {
            let Some(at) = self.queue.borrow_mut().pop_front() else {
                break;
            };
            let program = &self.programs[at.0];
            let mut start = vec![None; program.slots];
            for (slot, value) in at.1.iter().enumerate() {
                start[slot] = Some(value.clone());
            }
            let again = self.tables.borrow().get(&at).is_some_and(|x| x.run);
            self.turn.set((self.turn.get().0 + 1, again && program.linear));
            let rows = self.program(program, start, Some(&at));
            self.turn.set((self.turn.get().0, false));
            let mut tables = self.tables.borrow_mut();
            let table = tables.get_mut(&at).expect("a call in the queue has a table");
            table.run = true;
            let before = table.rows.len();
            for row in rows {
                let row = Rc::new(row);
                if table.has.insert(row.clone()) {
                    table.rows.push(row);
                }
            }
            if table.rows.len() > before {
                let mut queue = self.queue.borrow_mut();
                let again: Vec<Key> = table.readers.keys().filter(|x| !queue.contains(x)).cloned().collect();
                queue.extend(again);
            }
        }
        self.tables.borrow()[&key].rows.clone()
    }
}

fn value(bound: &Bound) -> Option<&Value> {
    match bound {
        Bound::Field(_, x) | Bound::Value(x) => Some(x),
        _ => None,
    }
}
fn operand<'x>(x: &'x Operand, row: &'x Row) -> Option<&'x Value> {
    match x {
        Operand::Slot(slot) => value(row[*slot].as_ref()?),
        Operand::Value(x) => Some(x),
    }
}
