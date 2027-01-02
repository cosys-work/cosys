//! SQLite under the log, and under the vault: SQLCipher in an app, which is why both take a key. The tables
//! are those of `@cosys/penlog`'s `engineSql` and `vaultSql`.

use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params_from_iter, Connection, ErrorCode, OptionalExtension, TransactionBehavior};
use zeroize::Zeroizing;

use crate::engine::{lock, refuse_twice, Engine, EngineError, Entry, Page};
use crate::index::SqlIndex;
use crate::sealed::Key;
use crate::signed::hex;
use crate::vault::{Keys, Vault, VaultError};

/// Values in one statement, under SQLite's oldest limit of 999.
pub(crate) const BATCH: usize = 400;
/// Every page that is not in the cache is deciphered again, and the names in these files are hashes, which lie anywhere. So
/// the cache may hold 16 MB, and what is asked for together is asked for in order. The write-ahead log is emptied into the file at
/// 1 MB. SQLite waits for 4, which for a small log is most of its room.
pub(crate) const READY: &str = "pragma journal_mode = wal; pragma synchronous = full; pragma cache_size = -16000; pragma wal_autocheckpoint = 256;";

fn in_order(names: &[String]) -> Vec<&str> {
    let mut names: Vec<&str> = names.iter().map(String::as_str).collect();
    names.sort_unstable();
    names
}

fn failed(e: rusqlite::Error) -> EngineError {
    match e.sqlite_error_code() {
        Some(ErrorCode::NotADatabase) => EngineError::Unreadable,
        _ => EngineError::Failed(e.to_string()),
    }
}

/// Opens an SQLCipher file, or refuses. A build whose SQLite cannot encrypt would take the key and write
/// everything open, so that is looked at first.
pub(crate) fn open(path: &Path, key: &Key) -> Result<Connection, EngineError> {
    let connection = Connection::open(path).map_err(failed)?;
    let cipher = connection.query_row("pragma cipher_version", [], |row| row.get::<_, String>(0));
    if cipher.is_err() {
        return Err(EngineError::NoCipher);
    }
    let text = Zeroizing::new(format!("pragma key = \"x'{}'\"", *Zeroizing::new(hex(key.as_bytes()))));
    connection.execute_batch(&text).map_err(failed)?;
    connection.query_row("select count(*) from sqlite_master", [], |_| Ok(())).map_err(failed)?;
    Ok(connection)
}

pub(crate) fn marks(count: usize, one: &str) -> String {
    vec![one; count].join(", ")
}

/// Not `without rowid`, though the key would then be there once: SQLite keeps such rows in the tree that it searches, and reads whole
/// tiles on its way to a key. With 100,000 records a save took 3 to 5 times as long.
const COLUMNS: &str = "(k text primary key not null, v blob not null)";

fn triggers() -> String {
    let refuse = "begin select raise(abort, 'pen is written in pen'); end";
    format!(
        "create trigger if not exists pen_no_update before update on pen {refuse};
         create trigger if not exists pen_no_delete before delete on pen {refuse};
         create trigger if not exists pen_no_replace before insert on pen when exists (select 1 from pen where k = new.k) {refuse};"
    )
}

/// Version 0.5.0 made the table `without rowid`. This gives such a log the table of today, all in one transaction.
fn move_rows(connection: &Connection) -> Result<(), rusqlite::Error> {
    let slow = || {
        let made: String = connection.query_row("select sql from sqlite_master where type = 'table' and name = 'pen'", [], |row| row.get(0))?;
        Ok::<_, rusqlite::Error>(made.trim_end().to_lowercase().ends_with("without rowid"))
    };
    if !slow()? {
        return Ok(());
    }
    let work = rusqlite::Transaction::new_unchecked(connection, TransactionBehavior::Immediate)?;
    // Another program may have moved them since.
    if slow()? {
        work.execute_batch(&format!(
            "create table pen_moved {COLUMNS};
             insert into pen_moved (k, v) select k, v from pen order by k;
             drop table pen;
             alter table pen_moved rename to pen;
             {}",
            triggers()
        ))?;
    }
    work.commit()
}

/// The log in SQLite.
pub struct SqlEngine(Mutex<Connection>);

impl SqlEngine {
    /// In an SQLCipher file of its own, made if there is none.
    pub fn open(path: &Path, key: &Key) -> Result<Self, EngineError> {
        Self::on(open(path, key)?)
    }

    /// On a connection that the log then has to itself. Whether its file is encrypted is the caller's to see to.
    pub fn on(connection: Connection) -> Result<Self, EngineError> {
        connection.execute_batch(&format!("{READY} create table if not exists pen {COLUMNS}; {}", triggers())).map_err(failed)?;
        // Where that fails, as on a full disk, the log goes on with the table it has.
        let _ = move_rows(&connection);
        Ok(SqlEngine(Mutex::new(connection)))
    }
}

fn select(connection: &Connection, keys: &[&str]) -> Result<Vec<Entry>, rusqlite::Error> {
    let mut out = Vec::new();
    for some in keys.chunks(BATCH) {
        let text = format!("select k, v from pen where k in ({})", marks(some.len(), "?"));
        let mut statement = connection.prepare_cached(&text)?;
        let rows = statement.query_map(params_from_iter(some), |row| Ok((row.get(0)?, row.get(1)?)))?;
        for row in rows {
            out.push(row?);
        }
    }
    Ok(out)
}

impl Engine for SqlEngine {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        let asked = in_order(keys);
        let found = select(&lock(&self.0), &asked).map_err(failed)?;
        let found: std::collections::HashMap<_, _> = found.into_iter().collect();
        Ok(keys.iter().map(|k| found.get(k).cloned()).collect())
    }

    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        let connection = lock(&self.0);
        let read = || -> Result<Vec<Entry>, rusqlite::Error> {
            // DEL is the last of ASCII, and no key holds it: what is not a letter or digit is escaped.
            let mut statement = connection.prepare_cached("select k, v from pen where k >= ?1 and k < ?1 || x'7f' order by k")?;
            let rows = statement.query_map([prefix], |row| Ok((row.get(0)?, row.get(1)?)))?;
            rows.collect()
        };
        read().map_err(failed)
    }

    fn page(&self, prefix: &str, after: Option<&str>) -> Result<Vec<Entry>, EngineError> {
        let connection = lock(&self.0);
        let read = || -> Result<Vec<Entry>, rusqlite::Error> {
            let text = "select k, v from pen where k >= ?1 and k < ?1 || x'7f' and k > ?2 order by k";
            let mut statement = connection.prepare_cached(text)?;
            let mut rows = statement.query((prefix, after.unwrap_or("")))?;
            let mut page = Page::default();
            while let Some(row) = rows.next()? {
                if !page.takes((row.get(0)?, row.get(1)?)) {
                    break;
                }
            }
            Ok(page.0)
        };
        read().map_err(failed)
    }

    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        refuse_twice(entries)?;
        let mut connection = lock(&self.0);
        // The write lock is taken at once, so what is read here still holds at the commit.
        let work = connection.transaction_with_behavior(TransactionBehavior::Immediate).map_err(failed)?;
        let mut entries: Vec<&Entry> = entries.iter().collect();
        entries.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let asked: Vec<&str> = entries.iter().map(|(k, _)| k.as_str()).collect();
        if let Some((key, _)) = select(&work, &asked).map_err(failed)?.into_iter().next() {
            return Err(EngineError::Held(key));
        }
        let mut insert = work.prepare_cached("insert into pen (k, v) values (?1, ?2)").map_err(failed)?;
        for (key, value) in entries {
            insert.execute((key, value)).map_err(failed)?;
        }
        drop(insert);
        work.commit().map_err(failed)
    }
}

/// The vault in SQLite, in a file apart from the log's. A destroyed key is overwritten in the file and the
/// write-ahead file is emptied. A disk or a backup can still hold old blocks, so the file is encrypted, and
/// has to be left out of backups that keep old versions.
pub struct SqlVault(Arc<Mutex<Connection>>);

impl SqlVault {
    pub fn open(path: &Path, key: &Key) -> Result<Self, VaultError> {
        Self::on(open(path, key).map_err(VaultError::Store)?)
    }

    /// On a connection that the vault then has to itself.
    pub fn on(connection: Connection) -> Result<Self, VaultError> {
        connection
            .execute_batch(
                &format!("{READY} pragma secure_delete = on;
                 create table if not exists vault (id text primary key not null, key blob not null) without rowid;
                 create table if not exists note (name text primary key not null, note blob not null) without rowid;"),
            )
            .map_err(store)?;
        Ok(SqlVault(Arc::new(Mutex::new(connection))))
    }

    /// An index of entities in this vault's file. Destroying a key then clears its record's entity out of the file as well, with
    /// one wait for the disk and not two.
    pub fn index(&self) -> Result<SqlIndex, EngineError> {
        SqlIndex::beside(self.0.clone())
    }
}

/// Works without a wait for the disk at the commit. What follows has to wait, or it must do no harm that a power cut takes
/// the work back.
pub(crate) fn unhurried<T>(connection: &mut Connection, work: impl FnOnce(&mut Connection) -> rusqlite::Result<T>) -> rusqlite::Result<T> {
    connection.execute_batch("pragma synchronous = normal")?;
    let done = work(connection);
    connection.execute_batch("pragma synchronous = full")?;
    done
}

fn store(e: rusqlite::Error) -> VaultError {
    VaultError::Store(failed(e))
}

impl Vault for SqlVault {
    fn put(&self, keys: &Keys) -> Result<(), VaultError> {
        let mut connection = lock(&self.0);
        let work = connection.transaction_with_behavior(TransactionBehavior::Immediate).map_err(store)?;
        for (id, key) in keys {
            let mut insert = work.prepare_cached("insert or ignore into vault (id, key) values (?1, ?2)").map_err(store)?;
            insert.execute((id, key.as_bytes())).map_err(store)?;
        }
        work.commit().map_err(store)
    }

    fn get(&self, ids: &[String]) -> Result<Keys, VaultError> {
        let connection = lock(&self.0);
        let mut out = Keys::new();
        for some in in_order(ids).chunks(BATCH) {
            let text = format!("select id, key from vault where id in ({})", marks(some.len(), "?"));
            let mut statement = connection.prepare_cached(&text).map_err(store)?;
            let rows = statement
                .query_map(params_from_iter(some), |row| Ok((row.get(0)?, Key::from_bytes(row.get(1)?))))
                .map_err(store)?;
            for row in rows {
                let (id, key) = row.map_err(store)?;
                out.insert(id, key);
            }
        }
        Ok(out)
    }

    fn destroy(&self, ids: &[String]) -> Result<(), VaultError> {
        let mut connection = lock(&self.0);
        // Emptying the write-ahead file waits for the disk, and nobody is told before that.
        let delete = |connection: &mut Connection| {
            let work = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
            for some in in_order(ids).chunks(BATCH) {
                let text = format!("delete from vault where id in ({})", marks(some.len(), "?"));
                work.prepare_cached(&text)?.execute(params_from_iter(some))?;
            }
            work.commit()
        };
        unhurried(&mut connection, delete).map_err(store)?;
        let busy: i64 = connection.query_row("pragma wal_checkpoint(truncate)", [], |row| row.get(0)).map_err(store)?;
        if busy == 0 {
            Ok(())
        } else {
            Err(VaultError::TraceRemains)
        }
    }

    fn note(&self, name: &str) -> Result<Option<Vec<u8>>, VaultError> {
        let connection = lock(&self.0);
        let mut found = connection.prepare_cached("select note from note where name = ?1").map_err(store)?;
        found.query_row([name], |row| row.get(0)).optional().map_err(store)
    }

    fn set_note(&self, name: &str, note: &[u8]) -> Result<(), VaultError> {
        let set = |connection: &mut Connection| connection.prepare_cached("insert or replace into note values (?1, ?2)")?.execute((name, note));
        unhurried(&mut lock(&self.0), set).map(drop).map_err(store)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn made(at: &Path) -> String {
        Connection::open(at).unwrap().query_row("select sql from sqlite_master where name = 'pen'", [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn a_log_of_0_5_0_gets_the_table_of_today_with_every_entry() {
        let folder = tempfile::tempdir().unwrap();
        let at = folder.path().join("pen.db");
        let old = Connection::open(&at).unwrap();
        old.execute_batch(&format!("{READY} create table pen {COLUMNS} without rowid; {}", triggers())).unwrap();
        for k in ["t/b", "r/a", "t/a"] {
            old.execute("insert into pen values (?, ?)", (k, k.as_bytes())).unwrap();
        }
        // Another program has the log open meanwhile, and goes on with it.
        let other = Connection::open(&at).unwrap();
        let count = |on: &Connection| on.prepare_cached("select count(*) from pen").unwrap().query_row([], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count(&other), 3);

        let engine = SqlEngine::on(old).unwrap();
        assert!(!made(&at).contains("rowid"));
        assert_eq!(engine.range("").unwrap(), ["r/a", "t/a", "t/b"].map(|k| (k.to_owned(), k.as_bytes().to_vec())));
        engine.write(&[("t/c".into(), vec![1])]).unwrap();
        assert!(engine.write(&[("t/a".into(), vec![1])]).is_err());
        assert_eq!(count(&other), 4);
        for change in ["update pen set v = x'00'", "delete from pen", "insert or replace into pen values ('t/a', x'00')"] {
            assert!(other.execute_batch(change).unwrap_err().to_string().contains("pen is written in pen"));
        }
    }

    #[test]
    fn a_log_that_cannot_be_moved_now_is_opened_as_it_is() {
        let folder = tempfile::tempdir().unwrap();
        let at = folder.path().join("pen.db");
        let old = Connection::open(&at).unwrap();
        old.execute_batch(&format!("{READY} create table pen {COLUMNS} without rowid; {}", triggers())).unwrap();
        old.execute("insert into pen values ('t/a', x'00')", []).unwrap();
        old.execute_batch("begin immediate").unwrap();
        let other = Connection::open(&at).unwrap();
        other.busy_timeout(std::time::Duration::ZERO).unwrap();
        let engine = SqlEngine::on(other).unwrap();
        assert_eq!(engine.range("").unwrap().len(), 1);
        assert!(made(&at).contains("without rowid"));
    }
}
