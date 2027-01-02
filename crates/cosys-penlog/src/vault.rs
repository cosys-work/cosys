//! Where the keys of sealed records are kept: the one place here that forgets. It is a store
//! of its own, never a table of the log.

use std::collections::BTreeMap;
use std::sync::Mutex;

use crate::engine::{lock, EngineError};
use crate::sealed::Key;

/// Keys by the name they are kept under: a record's id, or that of the move that gave the key.
pub type Keys = BTreeMap<String, Key>;

/// Why the vault did not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    /// Its store failed.
    Store(EngineError),
    /// The keys are deleted, but another reader holds pages of the file that still have them. Destroy
    /// them again later.
    TraceRemains,
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VaultError::Store(why) => write!(f, "the vault: {why}"),
            VaultError::TraceRemains => f.write_str("the keys are deleted, but another reader of the vault holds its old pages"),
        }
    }
}

impl std::error::Error for VaultError {}

pub trait Vault: Send + Sync {
    /// Keeps the keys, and returns once they would survive a power cut. A key already held is left.
    fn put(&self, keys: &Keys) -> Result<(), VaultError>;
    /// The keys held among these.
    fn get(&self, ids: &[String]) -> Result<Keys, VaultError>;
    /// Destroys these keys, and what earlier calls may have left of theirs when they were cut short.
    /// Safe to repeat.
    fn destroy(&self, ids: &[String]) -> Result<(), VaultError>;

    /// What the log noted last under this name, so that it need not go through all that was ever redacted when it opens. It belongs
    /// in the vault's own store: a vault that is put back as it was then says so, and the log destroys again what came back.
    /// One that keeps no notes costs time and nothing else.
    fn note(&self, _name: &str) -> Result<Option<Vec<u8>>, VaultError> {
        Ok(None)
    }
    /// Notes this in place of what was noted before. A power cut may take it back, and never the keys destroyed before it.
    fn set_note(&self, _name: &str, _note: &[u8]) -> Result<(), VaultError> {
        Ok(())
    }
}

impl<V: Vault + ?Sized> Vault for std::sync::Arc<V> {
    fn put(&self, keys: &Keys) -> Result<(), VaultError> {
        (**self).put(keys)
    }
    fn get(&self, ids: &[String]) -> Result<Keys, VaultError> {
        (**self).get(ids)
    }
    fn destroy(&self, ids: &[String]) -> Result<(), VaultError> {
        (**self).destroy(ids)
    }
    fn note(&self, name: &str) -> Result<Option<Vec<u8>>, VaultError> {
        (**self).note(name)
    }
    fn set_note(&self, name: &str, note: &[u8]) -> Result<(), VaultError> {
        (**self).set_note(name, note)
    }
}

/// In memory, for tests. A key is wiped when it is dropped.
#[derive(Default)]
pub struct MemoryVault(Mutex<Keys>, Mutex<BTreeMap<String, Vec<u8>>>);

impl Vault for MemoryVault {
    fn put(&self, keys: &Keys) -> Result<(), VaultError> {
        let mut held = lock(&self.0);
        for (id, key) in keys {
            held.entry(id.clone()).or_insert_with(|| key.clone());
        }
        Ok(())
    }
    fn get(&self, ids: &[String]) -> Result<Keys, VaultError> {
        let held = lock(&self.0);
        Ok(ids.iter().filter_map(|id| Some((id.clone(), held.get(id)?.clone()))).collect())
    }
    fn destroy(&self, ids: &[String]) -> Result<(), VaultError> {
        let mut held = lock(&self.0);
        ids.iter().for_each(|id| drop(held.remove(id)));
        Ok(())
    }
    fn note(&self, name: &str) -> Result<Option<Vec<u8>>, VaultError> {
        Ok(lock(&self.1).get(name).cloned())
    }
    fn set_note(&self, name: &str, note: &[u8]) -> Result<(), VaultError> {
        lock(&self.1).insert(name.to_owned(), note.to_vec());
        Ok(())
    }
}
