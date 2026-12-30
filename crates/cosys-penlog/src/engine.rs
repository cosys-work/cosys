//! What the log asks of the program that keeps its bytes: an ordered map that is only ever added to
//!. Every engine keeps the same keys and values as `@cosys/penlog`'s, so a log can move
//! between engines and between the two languages.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

/// A key and what is held under it. Keys are ASCII, so every engine sorts them alike.
pub type Entry = (String, Vec<u8>);

/// Why an engine did not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    /// A key is already held. Nothing of the write was kept.
    Held(String),
    /// The store's key is wrong, or what is on the disk was changed by something else.
    Unreadable,
    /// The store has no encryption, and was asked for it.
    NoCipher,
    /// The disk or the engine failed.
    Failed(String),
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EngineError::Held(key) => write!(f, "{key} is already written"),
            EngineError::Unreadable => f.write_str("the store does not open with this key"),
            EngineError::NoCipher => f.write_str("this build's SQLite cannot encrypt"),
            EngineError::Failed(why) => write!(f, "the store failed: {why}"),
        }
    }
}

impl std::error::Error for EngineError {}

pub trait Engine: Send + Sync {
    /// The values held under these keys, in their order.
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError>;
    /// Every entry whose key begins with `prefix`, sorted by key.
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError>;
    /// Some of the entries whose key begins with `prefix`, for reading a store that does not fit in memory. Give
    /// the last key of one page to get the next, in an order that is the engine's own. An empty page is the end.
    /// The prefix is empty, or ends in `/`.
    fn page(&self, prefix: &str, after: Option<&str>) -> Result<Vec<Entry>, EngineError> {
        let mut page = Page::default();
        for entry in self.range(prefix)? {
            if after.is_none_or(|a| entry.0.as_str() > a) && !page.takes(entry) {
                break;
            }
        }
        Ok(page.0)
    }
    /// Adds all of the entries or none, and returns once they would survive a power cut. When a key is
    /// already held it adds none. No verb changes or removes an entry.
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError>;
}

impl<E: Engine + ?Sized> Engine for std::sync::Arc<E> {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        (**self).read(keys)
    }
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        (**self).range(prefix)
    }
    fn page(&self, prefix: &str, after: Option<&str>) -> Result<Vec<Entry>, EngineError> {
        (**self).page(prefix, after)
    }
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        (**self).write(entries)
    }
}

/// Entries and bytes in one page. The entry that goes over is still in it, so that a page is never empty
/// for being too small.
pub(crate) const PAGE: (usize, usize) = (1000, 8 << 20);

#[derive(Default)]
pub(crate) struct Page(pub(crate) Vec<Entry>, usize);

impl Page {
    /// Adds an entry, and says whether there is room for another.
    pub(crate) fn takes(&mut self, entry: Entry) -> bool {
        self.1 += entry.0.len() + entry.1.len();
        self.0.push(entry);
        self.0.len() < PAGE.0 && self.1 < PAGE.1
    }
}

/// The state behind a lock. Nothing here leaves it half changed, so a panic elsewhere does no harm.
pub(crate) fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

/// In memory, for tests.
#[derive(Default)]
pub struct MemoryEngine(Mutex<BTreeMap<String, Vec<u8>>>);

impl Engine for MemoryEngine {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        let map = lock(&self.0);
        Ok(keys.iter().map(|k| map.get(k).cloned()).collect())
    }
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        let map = lock(&self.0);
        let from = map.range(prefix.to_owned()..).take_while(|(k, _)| k.starts_with(prefix));
        Ok(from.map(|(k, v)| (k.clone(), v.clone())).collect())
    }
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        let mut map = lock(&self.0);
        refuse_twice(entries)?;
        if let Some((key, _)) = entries.iter().find(|(k, _)| map.contains_key(k)) {
            return Err(EngineError::Held(key.clone()));
        }
        map.extend(entries.iter().cloned());
        Ok(())
    }
}

/// A write that names one key twice would keep one of the two values, and engines differ on which.
pub(crate) fn refuse_twice(entries: &[Entry]) -> Result<(), EngineError> {
    let mut seen = std::collections::HashSet::new();
    match entries.iter().find(|(k, _)| !seen.insert(k)) {
        Some((key, _)) => Err(EngineError::Held(key.clone())),
        None => Ok(()),
    }
}
