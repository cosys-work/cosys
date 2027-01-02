//! A table of versions for each concept, for questions that go by what is in the records, such as every open
//! visit of a ward. A read by entity needs none of this: [`Log::heads`] gives it.
//!
//! Each record is a row with typed columns, so an update adds a row and a value of the past stays where it was. The view
//! that has the table's name gives the versions in force, and `<name>_versions` all of them, with
//!
//! | column | what it says |
//! | --- | --- |
//! | `id`, `entity`, `author`, `stamp` | the record's own |
//! | `replaced_at` | the least stamp of the records held that replace or end it, or null while it is in force |
//! | `doubted` | 1 when a record that cannot be read here says it replaces or ends it |
//!
//! So `stamp <= :t and (replaced_at is null or replaced_at > :t)` gives what was in force at the time `:t`, as far as it is known now.
//!
//! The tables are made from the log and can be thrown away. They hold content in the open, so their file is this device's
//! alone and is encrypted.

use std::collections::BTreeSet;
use std::path::Path;

use rusqlite::types::{Value as Sql, ValueRef};
use rusqlite::{params_from_iter, Connection, OptionalExtension, Transaction};
use serde_json::Value;

use crate::columns::value_at;
use crate::engine::EngineError;
use crate::index::overwrite;
use crate::log::{Content, Log, LogError, RETRACTS, SUPERSEDES};
use crate::record::Record;
use crate::sealed::Key;
use crate::sql::{open, unhurried, READY};
use crate::views::{shown, Kind, View};

/// Written with what the tables are made from. Another form of them is made again.
const FORM: u32 = 1;
const OWN: [&str; 6] = ["id", "entity", "author", "stamp", "replaced_at", "doubted"];

/// One concept as a table.
#[derive(Debug, Clone, PartialEq)]
pub struct VersionedTable {
    name: String,
    view: View,
    by: Vec<Vec<String>>,
    ended_by: Option<String>,
}

fn is_name(name: &str) -> bool {
    let mut letters = name.bytes();
    letters.next().is_some_and(|c| c.is_ascii_lowercase()) && letters.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'_')
}

impl VersionedTable {
    /// `view` says the concept and the columns, as a table of `@cosys/penlog` does. The error is what is wrong with it.
    pub fn new(name: &str, view: View) -> Result<VersionedTable, String> {
        if !view.is_of_records() {
            return Err(format!("{name} has a row for each version, so its view gives one row for a record"));
        }
        if let Some(bad) = [name].into_iter().chain(view.columns.iter().map(|x| x.0.as_str())).find(|x| !is_name(x)) {
            return Err(format!("{bad:?} is not a name of small letters, digits and _"));
        }
        if let Some((own, ..)) = view.columns.iter().find(|x| OWN.contains(&x.0.as_str())) {
            return Err(format!("{name} has a column {own} already"));
        }
        if ["sqlite_", "penlog_"].iter().any(|x| name.starts_with(x)) || ["_versions", "_replaced"].iter().any(|x| name.ends_with(x)) {
            return Err(format!("{name} is the name of another table"));
        }
        Ok(VersionedTable { name: name.to_owned(), view, by: vec![], ended_by: None })
    }

    /// Finds versions by these columns, in this order, without looking at the others: those in force, and those of an earlier time.
    pub fn found_by(mut self, columns: &[&str]) -> Result<VersionedTable, String> {
        let has = |x: &&str| OWN.contains(x) || self.view.columns.iter().any(|(name, ..)| name == x);
        if columns.is_empty() || !columns.iter().all(has) {
            return Err(format!("{} has no columns {columns:?}", self.name));
        }
        self.by.push(columns.iter().map(|x| (*x).to_owned()).collect());
        Ok(self)
    }

    /// The concept of the requests by which its records are ended, such as `deletion-request@1`: what `delete` of a PrismQL schema
    /// names. A record then stays until the request for it is held too. Without one, the record that ends it is enough.
    pub fn ended_by(mut self, requests: &str) -> VersionedTable {
        self.ended_by = Some(requests.to_owned());
        self
    }

    fn make(&self) -> String {
        let name = &self.name;
        let of = |kind: &Kind| match kind {
            Kind::Text => "text",
            Kind::Real => "real",
            Kind::Int | Kind::Bool => "integer",
        };
        let columns: String = self.view.columns.iter().map(|(column, _, kind)| format!(", \"{column}\" {}", of(kind))).collect();
        let indexes = self.by.iter().enumerate().map(|(n, by)| {
            let by: Vec<String> = by.iter().map(|x| format!("\"{x}\"")).collect();
            format!("create index \"{name}_by_{n}\" on \"{name}_versions\" ({}, replaced_at);", by.join(", "))
        });
        format!(
            "create table \"{name}_versions\" (
               n integer primary key, id text not null unique, entity text not null, author text not null, stamp integer not null,
               replaced_at integer, doubted integer not null default 0{columns}
             );
             create index \"{name}_entity\" on \"{name}_versions\" (entity, stamp);
             create view \"{name}\" as select * from \"{name}_versions\" where replaced_at is null;
             create table \"{name}_replaced\" (
               id text not null, by_id text not null, request text not null, entity text, stamp integer not null, primary key (id, by_id, request)
             ) without rowid;
             create index \"{name}_request\" on \"{name}_replaced\" (request) where request != '';
             {}",
            indexes.collect::<String>()
        )
    }

    /// Takes in a record as it stands now, in place of how it stood. Gives whether something of it was forgotten.
    fn take(&self, work: &Transaction, record: &Record, is_open: bool) -> rusqlite::Result<bool> {
        let name = &self.name;
        let id = &record.id;
        let gone = work.prepare_cached(&format!("delete from \"{name}_versions\" where id = ?1"))?.execute([id])?;
        let mut again: BTreeSet<&str> = BTreeSet::new();
        // Of a record that cannot be read, what it replaces still counts as a doubt, and its entity is not known.
        let entity = is_open.then_some(&record.entity);
        // One that ends another is not a version itself.
        let ends = record.refs.iter().any(|x| x.role == RETRACTS);
        let request = record.refs.iter().find(|x| x.role == "answers").filter(|_| self.ended_by.is_some());
        for old in record.refs.iter().filter(|x| x.role == SUPERSEDES || x.role == RETRACTS) {
            let request = request.filter(|_| old.role == RETRACTS).map_or("", |x| x.target.as_str());
            let text = format!("insert or replace into \"{name}_replaced\" (id, by_id, request, entity, stamp) values (?1, ?2, ?3, ?4, ?5)");
            work.prepare_cached(&text)?.execute((&old.target, id, request, entity, record.stamp))?;
            again.insert(&old.target);
        }
        if is_open && !ends {
            let columns = &self.view.columns;
            let names: String = columns.iter().map(|(column, ..)| format!(", \"{column}\"")).collect();
            let marks: String = (5..5 + columns.len()).map(|n| format!(", ?{n}")).collect();
            let own = [Sql::from(id.clone()), record.entity.clone().into(), record.author.clone().into(), record.stamp.into()];
            let cells = columns.iter().map(|(_, path, kind)| cell(at(record, path).and_then(|x| shown(&x, *kind))));
            let text = format!("insert into \"{name}_versions\" (id, entity, author, stamp{names}) values (?1, ?2, ?3, ?4{marks})");
            work.prepare_cached(&text)?.execute(params_from_iter(own.into_iter().chain(cells)))?;
            again.insert(id);
        }
        for id in again {
            self.settle(work, id)?;
        }
        Ok(gone > 0 && !is_open)
    }

    /// Works out again whether a version is in force.
    fn settle(&self, work: &Transaction, id: &str) -> rusqlite::Result<()> {
        let name = &self.name;
        // What counts is about the same entity, or cannot be read, and is asked for where it has to be.
        let counts = |of: &str| {
            format!(
                "from \"{name}_replaced\" as r where r.id = v.id and {of} and (r.request = '' or exists (
                   select 1 from penlog_asks as a where a.id = r.request and (a.entity is null or a.entity = v.entity)
                     and (a.target = v.id or (a.target = '*' and v.stamp <= a.stamp))))"
            )
        };
        let text = format!(
            "update \"{name}_versions\" as v set replaced_at = (select min(r.stamp) {}), doubted = exists (select 1 {})
             where id = ?1 and exists (select 1 from \"{name}_replaced\" as r where r.id = v.id) + (replaced_at is not null) + doubted > 0",
            counts("r.entity = v.entity"),
            counts("r.entity is null")
        );
        work.prepare_cached(&text)?.execute([id])?;
        Ok(())
    }

    /// Looks again at the versions that a request may have ended.
    fn asked(&self, work: &Transaction, request: &str) -> rusqlite::Result<()> {
        let text = format!("select id from \"{}_replaced\" where request != '' and request = ?1", self.name);
        let ids: Vec<String> = work.prepare_cached(&text)?.query_map([request], |row| row.get(0))?.collect::<Result<_, _>>()?;
        ids.iter().try_for_each(|id| self.settle(work, id))
    }
}

/// Notes what a request asks for. One that asks for everything and for a record too asks for nothing, as in PrismQL.
fn take_request(work: &Transaction, record: &Record, is_open: bool) -> rusqlite::Result<()> {
    let targets: BTreeSet<&str> = record.refs.iter().filter(|x| x.role == "asks").map(|x| x.target.as_str()).collect();
    if record.refs.iter().any(|x| x.role == RETRACTS) || (targets.contains("*") && targets.len() > 1) {
        return Ok(());
    }
    let entity = is_open.then_some(&record.entity);
    for target in targets {
        let text = "insert or replace into penlog_asks (id, target, entity, stamp) values (?1, ?2, ?3, ?4)";
        work.prepare_cached(text)?.execute((&record.id, target, entity, record.stamp))?;
    }
    Ok(())
}

/// What lies at a path of a record, as `Columns` reads it.
fn at(record: &Record, path: &str) -> Option<Value> {
    match path {
        "@id" => Some(record.id.as_str().into()),
        "@author" => Some(record.author.as_str().into()),
        "@stamp" => Some(record.stamp.into()),
        "@entity" => Some(record.entity.as_str().into()),
        _ => match path.strip_prefix("@ref.") {
            Some(role) => {
                let mut found = record.refs.iter().filter(|x| x.role == role);
                found.next().filter(|_| found.next().is_none()).map(|x| x.target.as_str().into())
            }
            None => value_at(&record.body, path).cloned(),
        },
    }
}

fn cell(value: Option<Value>) -> Sql {
    match value {
        None | Some(Value::Null) => Sql::Null,
        Some(Value::Bool(x)) => Sql::Integer(x.into()),
        Some(Value::Number(x)) => match x.as_i64() {
            Some(whole) => Sql::Integer(whole),
            None => x.as_f64().map_or(Sql::Null, Sql::Real),
        },
        Some(Value::String(x)) => Sql::Text(x),
        Some(other) => Sql::Text(other.to_string()),
    }
}

fn why(e: rusqlite::Error) -> LogError {
    LogError::Projection(e.to_string())
}

/// The tables of versions of one log, in SQLite.
pub struct VersionedTables {
    file: Connection,
    tables: Vec<VersionedTable>,
}

impl VersionedTables {
    /// In an SQLCipher file of its own, made if there is none. When the tables are not those it was made with, it is made again.
    /// The file can be deleted while nobody uses it.
    pub fn open(path: &Path, key: &Key, tables: Vec<VersionedTable>) -> Result<Self, EngineError> {
        Self::on(open(path, key)?, tables)
    }

    /// On a connection that the tables then have to themselves. Whether its file is encrypted is the caller's to see to.
    pub fn on(mut file: Connection, tables: Vec<VersionedTable>) -> Result<Self, EngineError> {
        let mut names = BTreeSet::new();
        if let Some(twice) = tables.iter().find(|x| !names.insert(&x.name)) {
            return Err(EngineError::Failed(format!("two tables are called {}", twice.name)));
        }
        let made = |file: &mut Connection| -> rusqlite::Result<()> {
            file.execute_batch(&format!("{READY} pragma secure_delete = on;"))?;
            let work = file.transaction()?;
            work.execute_batch(
                "create table if not exists penlog_at (one integer primary key check (one = 1), number integer not null, made_from text not null);",
            )?;
            let from = format!("{FORM} {tables:?}");
            let was: Option<String> = work.query_row("select made_from from penlog_at", [], |row| row.get(0)).optional()?;
            if was.as_ref() != Some(&from) {
                let text = "select type, name from sqlite_master where type in ('view', 'table') and name not like 'sqlite_%' and name != 'penlog_at' order by type desc";
                let old: Vec<(String, String)> = work.prepare(text)?.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<Result<_, _>>()?;
                for (kind, name) in old {
                    work.execute_batch(&format!("drop {kind} \"{name}\";"))?;
                }
                work.execute_batch(
                    "create table penlog_asks (id text not null, target text not null, entity text, stamp integer not null, primary key (id, target)) without rowid;",
                )?;
                for table in &tables {
                    work.execute_batch(&table.make())?;
                }
                work.execute("insert or replace into penlog_at values (1, 0, ?1)", [from])?;
            }
            work.commit()
        };
        made(&mut file).map_err(|e| EngineError::Failed(e.to_string()))?;
        Ok(VersionedTables { file, tables })
    }

    /// Takes in what a log was brought since the last time, all in one step. Call it after every write and once at the start.
    /// What was redacted is gone from the file once this returns.
    pub fn follow(&mut self, log: &Log) -> Result<u64, LogError> {
        let at: i64 = self.file.query_row("select number from penlog_at", [], |row| row.get(0)).map_err(why)?;
        let concepts: Vec<String> =
            self.tables.iter().flat_map(|x| [Some(x.view.concept.clone()), x.ended_by.clone()]).flatten().collect::<BTreeSet<_>>().into_iter().collect();
        if u64::try_from(at) == Ok(log.last()?) {
            return Ok(at as u64);
        }
        let (last, rows) = log.rows_since(at as u64, &concepts)?;
        let tables = &self.tables;
        let forgot = unhurried(&mut self.file, |file| {
            let work = file.transaction()?;
            let mut forgot = false;
            for row in &rows {
                let of_requests = || tables.iter().filter(|x| x.ended_by.as_ref() == Some(&row.record.concept));
                if of_requests().next().is_some() {
                    take_request(&work, &row.record, row.content == Content::Open)?;
                }
                of_requests().try_for_each(|table| table.asked(&work, &row.record.id))?;
                for table in tables.iter().filter(|x| x.view.concept == row.record.concept) {
                    forgot |= table.take(&work, &row.record, row.content == Content::Open)?;
                }
            }
            work.execute("update penlog_at set number = ?1", [last as i64])?;
            work.commit()?;
            Ok(forgot)
        })
        .map_err(why)?;
        if forgot {
            overwrite(&self.file).map_err(LogError::Projection)?;
        } else if at == 0 {
            // The first time writes everything twice, and the second copy is of no more use.
            let _ = overwrite(&self.file);
        }
        Ok(last)
    }

    /// Asks in SQL, with `?1` and so on for the values given. Only a question is taken: a row is changed by appending a version to
    /// the log, and by nothing else. A yes or no is 1 or 0.
    pub fn ask(&self, sql: &str, given: &[Value]) -> Result<Vec<Vec<Value>>, LogError> {
        let mut statement = self.file.prepare_cached(sql).map_err(why)?;
        if !statement.readonly() {
            return Err(LogError::Projection("a table of versions is only read: append a version to the log".into()));
        }
        let columns = statement.column_count();
        let read = |row: &rusqlite::Row| {
            (0..columns)
                .map(|n| {
                    Ok(match row.get_ref(n)? {
                        ValueRef::Null | ValueRef::Blob(_) => Value::Null,
                        ValueRef::Integer(x) => x.into(),
                        ValueRef::Real(x) => x.into(),
                        ValueRef::Text(x) => String::from_utf8_lossy(x).into(),
                    })
                })
                .collect()
        };
        let given = given.iter().map(|x| cell(Some(x.clone())));
        let rows = statement.query_map(params_from_iter(given), read).map_err(why)?;
        rows.collect::<rusqlite::Result<_>>().map_err(why)
    }
}
