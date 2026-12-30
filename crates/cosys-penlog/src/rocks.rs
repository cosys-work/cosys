//! RocksDB under the log, on computers. It is opened only beneath `Encrypted`: its
//! files, its own notes among them, hold keys as they are given.

use std::path::Path;
use std::sync::Mutex;

use rocksdb::{BlockBasedOptions, DBRecoveryMode, Direction, IteratorMode, Options, WriteBatch, WriteOptions, DB};

use crate::disk::Encrypted;
use crate::engine::{lock, refuse_twice, Engine, EngineError, Entry, Page};
use crate::sealed::Key;

/// RocksDB, with all it holds encrypted.
pub type RocksEngine = Encrypted<Rocks>;

/// The store itself. `RocksEngine::in_folder` is the way to one.
pub struct Rocks {
    db: DB,
    /// One write at a time, so that what a write reads still holds when it lands.
    writing: Mutex<()>,
}

fn failed(e: rocksdb::Error) -> EngineError {
    EngineError::Failed(e.into_string())
}

impl Encrypted<Rocks> {
    /// Opens a store in this folder, made if there is none. One process at a time can have it open. A key
    /// that is not the store's is refused.
    pub fn in_folder(path: &Path, key: &Key) -> Result<Self, EngineError> {
        let mut options = Options::default();
        options.create_if_missing(true);
        options.set_paranoid_checks(true);
        options.set_keep_log_file_num(2);
        // Every write is synced, so only the last can be torn. The default would also drop what follows
        // damage in the middle, and say nothing.
        options.set_wal_recovery_mode(DBRecoveryMode::TolerateCorruptedTailRecords);
        // Every write first asks whether its names are free, and nearly always they are.
        let mut blocks = BlockBasedOptions::default();
        blocks.set_bloom_filter(10.0, false);
        options.set_block_based_table_factory(&blocks);
        options.set_memtable_whole_key_filtering(true);
        options.set_memtable_prefix_bloom_ratio(0.05);
        let db = DB::open(&options, path).map_err(failed)?;
        Encrypted::open(Rocks { db, writing: Mutex::new(()) }, key)
    }
}

fn text(key: &[u8]) -> Result<String, EngineError> {
    std::str::from_utf8(key).map(str::to_owned).map_err(|_| EngineError::Unreadable)
}

impl Engine for Rocks {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        self.db.multi_get(keys).into_iter().map(|v| v.map_err(failed)).collect()
    }

    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        let mut out = Vec::new();
        for entry in self.db.iterator(IteratorMode::From(prefix.as_bytes(), Direction::Forward)) {
            let (key, value) = entry.map_err(failed)?;
            if !key.starts_with(prefix.as_bytes()) {
                break;
            }
            out.push((text(&key)?, value.into_vec()));
        }
        Ok(out)
    }

    fn page(&self, prefix: &str, after: Option<&str>) -> Result<Vec<Entry>, EngineError> {
        let mut page = Page::default();
        for entry in self.db.iterator(IteratorMode::From(after.unwrap_or(prefix).as_bytes(), Direction::Forward)) {
            let (key, value) = entry.map_err(failed)?;
            if !key.starts_with(prefix.as_bytes()) {
                break;
            }
            let key = text(&key)?;
            if after != Some(&key) && !page.takes((key, value.into_vec())) {
                break;
            }
        }
        Ok(page.0)
    }

    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        refuse_twice(entries)?;
        let _turn = lock(&self.writing);
        let keys: Vec<String> = entries.iter().map(|(k, _)| k.clone()).collect();
        if let Some(at) = self.read(&keys)?.iter().position(Option::is_some) {
            return Err(EngineError::Held(keys[at].clone()));
        }
        let mut batch = WriteBatch::default();
        entries.iter().for_each(|(k, v)| batch.put(k, v));
        let mut synced = WriteOptions::default();
        synced.set_sync(true);
        self.db.write_opt(batch, &synced).map_err(failed)
    }
}
