//! Which records are about an entity. A sealed record hides its entity, so without this a read of one
//! entity opens every record of its concept.
//!
//! An index is made from the log and can be thrown away. What it names is only where to look: the log opens each record
//! and looks for itself, so an index that names too much costs time and changes no answer. It holds entities in the
//! open, so it is this device's alone, and it forgets a record's in the same step as the record's key is destroyed.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params_from_iter, Connection, OptionalExtension};

use crate::engine::{lock, EngineError};
use crate::sealed::Key;
use crate::sql::{marks, open, unhurried, BATCH, READY};

/// What an index is told of one record, in place of what it was told of it before.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct About {
    pub id: String,
    pub concept: String,
    /// The entities that a read may find it under. With none, nothing of it is kept.
    pub entities: Vec<String>,
}

/// A store of entities that the log keeps for itself. The error is why the store failed.
pub trait Index: Send {
    /// The point of the log that this was made up to, or `None` when it is empty.
    fn point(&self) -> Result<Option<String>, String>;
    /// Takes in these records, and the point if one is given, all in one step. Safe to repeat. What it forgets is gone from
    /// its store once this returns, or once the vault has destroyed the keys, which the log has it do next.
    fn learn(&mut self, point: Option<&str>, records: &[About]) -> Result<(), String>;
    /// The records it has under an entity, of one concept or of all.
    fn find(&self, concept: Option<&str>, entity: &str) -> Result<Vec<String>, String>;
    /// Forgets everything, the point too.
    fn clear(&mut self) -> Result<(), String>;
}

/// In memory, and made again whenever the log is opened.
#[derive(Default)]
pub struct MemoryIndex {
    point: Option<String>,
    /// By entity, then by concept.
    ids: HashMap<String, HashMap<String, BTreeSet<String>>>,
    known: HashMap<String, (String, Vec<String>)>,
}

impl Index for MemoryIndex {
    fn point(&self) -> Result<Option<String>, String> {
        Ok(self.point.clone())
    }

    fn learn(&mut self, point: Option<&str>, records: &[About]) -> Result<(), String> {
        for About { id, concept, entities } in records {
            if let Some((concept, entities)) = self.known.remove(id) {
                for entity in entities {
                    let Some(by) = self.ids.get_mut(&entity) else { continue };
                    if let Some(ids) = by.get_mut(&concept) {
                        ids.remove(id);
                        if ids.is_empty() {
                            by.remove(&concept);
                        }
                    }
                    if by.is_empty() {
                        self.ids.remove(&entity);
                    }
                }
            }
            for entity in entities {
                self.ids.entry(entity.clone()).or_default().entry(concept.clone()).or_default().insert(id.clone());
            }
            if !entities.is_empty() {
                self.known.insert(id.clone(), (concept.clone(), entities.clone()));
            }
        }
        if let Some(point) = point {
            self.point = Some(point.to_owned());
        }
        Ok(())
    }

    fn find(&self, concept: Option<&str>, entity: &str) -> Result<Vec<String>, String> {
        let Some(by) = self.ids.get(entity) else { return Ok(Vec::new()) };
        Ok(match concept {
            Some(concept) => by.get(concept).into_iter().flatten().cloned().collect(),
            None => by.values().flatten().cloned().collect(),
        })
    }

    fn clear(&mut self) -> Result<(), String> {
        *self = MemoryIndex::default();
        Ok(())
    }
}

/// In SQLite, so that opening the log does not make it again. What it forgets is overwritten in the file.
pub struct SqlIndex {
    file: Arc<Mutex<Connection>>,
    /// Whether a vault has the file too, and empties the write-ahead file whenever it destroys a key.
    with_vault: bool,
}

fn why(e: rusqlite::Error) -> String {
    e.to_string()
}

impl SqlIndex {
    /// In an SQLCipher file of its own, made if there is none. The file can be deleted while the log is closed. An index in
    /// the vault's file is quicker to redact (`SqlVault::index`).
    pub fn open(path: &Path, key: &Key) -> Result<Self, EngineError> {
        Self::on(open(path, key)?)
    }

    /// On a connection that the index then has to itself. Whether its file is encrypted is the caller's to see to.
    pub fn on(connection: Connection) -> Result<Self, EngineError> {
        let ready = connection.execute_batch(&format!("{READY} pragma secure_delete = on;"));
        ready.map_err(|e| EngineError::Failed(e.to_string()))?;
        Self::made(Arc::new(Mutex::new(connection)), false)
    }

    pub(crate) fn beside(vault: Arc<Mutex<Connection>>) -> Result<Self, EngineError> {
        Self::made(vault, true)
    }

    fn made(file: Arc<Mutex<Connection>>, with_vault: bool) -> Result<Self, EngineError> {
        let tables = "create table if not exists point (one integer primary key check (one = 1), point text not null);
             create table if not exists about (
               entity text not null, concept text not null, id text not null, primary key (entity, concept, id)
             ) without rowid;
             create index if not exists about_id on about (id);";
        lock(&file).execute_batch(tables).map_err(|e| EngineError::Failed(e.to_string()))?;
        Ok(SqlIndex { file, with_vault })
    }
}

/// Takes what was deleted out of the write-ahead file too.
fn overwrite(connection: &Connection) -> Result<(), String> {
    let busy: i64 = connection.query_row("pragma wal_checkpoint(truncate)", [], |row| row.get(0)).map_err(why)?;
    if busy == 0 {
        Ok(())
    } else {
        Err("what it forgot is still in its old pages, which another reader holds".into())
    }
}

impl Index for SqlIndex {
    fn point(&self) -> Result<Option<String>, String> {
        lock(&self.file).query_row("select point from point", [], |row| row.get(0)).optional().map_err(why)
    }

    fn learn(&mut self, point: Option<&str>, records: &[About]) -> Result<(), String> {
        let mut file = lock(&self.file);
        // A power cut may take the last steps back, and never a part of one. The log then tells it those again.
        let learn = |file: &mut Connection| {
            let work = file.transaction()?;
            let mut forgot = 0;
            let mut ids: Vec<&str> = records.iter().map(|r| r.id.as_str()).collect();
            ids.sort_unstable();
            for some in ids.chunks(BATCH) {
                let text = format!("delete from about where id in ({})", marks(some.len(), "?"));
                forgot += work.prepare_cached(&text)?.execute(params_from_iter(some))?;
            }
            let mut insert = work.prepare_cached("insert or ignore into about (entity, concept, id) values (?1, ?2, ?3)")?;
            let rows = records.iter().flat_map(|r| r.entities.iter().map(move |entity| (entity, &r.concept, &r.id)));
            let mut rows: Vec<_> = rows.collect();
            rows.sort_unstable();
            for row in rows {
                insert.execute(row)?;
            }
            drop(insert);
            if let Some(point) = point {
                work.execute("insert or replace into point (one, point) values (1, ?1)", [point])?;
            }
            work.commit()?;
            Ok(forgot)
        };
        let forgot = unhurried(&mut file, learn).map_err(why)?;
        if forgot > 0 && !self.with_vault {
            overwrite(&file)?;
        }
        Ok(())
    }

    fn find(&self, concept: Option<&str>, entity: &str) -> Result<Vec<String>, String> {
        let file = lock(&self.file);
        let read = || -> rusqlite::Result<Vec<String>> {
            let Some(concept) = concept else {
                let mut statement = file.prepare_cached("select id from about where entity = ?1")?;
                let ids = statement.query_map([entity], |row| row.get(0))?;
                return ids.collect();
            };
            let mut statement = file.prepare_cached("select id from about where entity = ?1 and concept = ?2")?;
            let ids = statement.query_map((entity, concept), |row| row.get(0))?;
            ids.collect()
        };
        read().map_err(why)
    }

    fn clear(&mut self) -> Result<(), String> {
        let file = lock(&self.file);
        file.execute_batch("begin; delete from about; delete from point; commit;").map_err(why)?;
        overwrite(&file)
    }
}
