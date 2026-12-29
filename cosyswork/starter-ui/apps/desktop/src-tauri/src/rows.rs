//! The device's rows in SQLite, which are only ever added, and its notes, which can change.
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

pub struct Rows(Connection);

impl Rows {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open(path)?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS rows (id TEXT PRIMARY KEY, row TEXT NOT NULL) STRICT;
             CREATE TABLE IF NOT EXISTS notes (name TEXT PRIMARY KEY, text TEXT NOT NULL) STRICT;",
        )?;
        Ok(Self(db))
    }

    pub fn all(&self) -> Result<Vec<Value>, String> {
        let mut find = self.0.prepare("SELECT row FROM rows ORDER BY id").map_err(text)?;
        let found = find.query_map([], |row| row.get::<_, String>(0)).map_err(text)?;
        found.map(|row| serde_json::from_str(&row.map_err(text)?).map_err(text)).collect()
    }

    /// All of them or none. A row whose id is already held stays as it is.
    pub fn add(&mut self, rows: &[Value]) -> Result<(), String> {
        let change = self.0.transaction().map_err(text)?;
        for row in rows {
            let id = row["id"].as_str().ok_or("a row has no id")?;
            change
                .execute("INSERT OR IGNORE INTO rows VALUES (?1, ?2)", params![id, row.to_string()])
                .map_err(text)?;
        }
        change.commit().map_err(text)
    }

    pub fn note(&self, name: &str) -> Result<Option<String>, String> {
        let found = self.0.query_row("SELECT text FROM notes WHERE name = ?1", [name], |row| row.get(0));
        found.optional().map_err(text)
    }

    pub fn keep_note(&self, name: &str, note: &str) -> Result<(), String> {
        self.0.execute("INSERT OR REPLACE INTO notes VALUES (?1, ?2)", [name, note]).map(|_| ()).map_err(text)
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rows_are_kept_in_order_and_never_changed() {
        let folder = std::env::temp_dir().join(format!("my-app-rows-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("rows.db");
        let (a, b) = (json!({"id": "a", "payload": "1"}), json!({"id": "b", "payload": "2"}));

        let mut rows = Rows::open(&file).unwrap();
        rows.add(&[b.clone(), a.clone()]).unwrap();
        rows.add(&[json!({"id": "a", "payload": "changed"})]).unwrap();
        assert!(rows.add(&[json!({"id": "c"}), json!({"no": "id"})]).is_err());
        rows.keep_note("port", "1").unwrap();
        rows.keep_note("port", "2").unwrap();
        assert_eq!((rows.note("port").unwrap(), rows.note("none").unwrap()), (Some("2".into()), None));
        drop(rows);

        assert_eq!(Rows::open(&file).unwrap().all().unwrap(), [a, b]);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
