//! Where a log finds tiles and leaves them. An app brings what reaches its mailbox or
//! another device, since this crate makes no network call and names no host.

use std::sync::Mutex;

use crate::engine::lock;
use crate::interest::Interest;

/// What came to a source after a point in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tail {
    /// In the order they came to the source, if it keeps one. A pull starts with the last.
    pub names: Vec<String>,
    /// The point to ask from next time, or `None` when nothing has come yet.
    pub up_to: Option<String>,
    /// Whether these are all of the source's tiles: it was not asked from a point, or does not know it.
    pub whole: bool,
    /// What the source itself takes from others.
    pub takes: Takes,
}

/// What a source says of its own interest.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Takes {
    /// It does not say, as a mailbox cannot.
    #[default]
    Unsaid,
    Everything,
    Only(Interest),
}

/// What a log pulls from: a store that devices share, or another device's log (`Log::served`).
pub trait Source {
    /// The name a tile is kept under.
    fn name_of(&self, tile: &str) -> String {
        tile.to_owned()
    }
    /// Whether a tile may be under this name, for a source that has more than one for it.
    fn may_name(&self, tile: &str, name: &str) -> bool {
        self.name_of(tile) == name
    }
    fn list(&self) -> Result<Vec<String>, String>;
    /// The bytes under a name. What they claim to be is checked by the log that takes them.
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String>;
    /// The names that came after a point, so that a pull costs what is new and not what is there. A source
    /// that keeps no such order is listed whole. One that can read its tiles names only those the interest
    /// takes. A mailbox cannot, and names them all.
    fn since(&self, _after: Option<&str>, _interest: Option<&Interest>) -> Result<Tail, String> {
        Ok(Tail { names: self.list()?, up_to: None, whole: true, takes: Takes::Unsaid })
    }
}

/// A store that devices share.
pub trait Remote: Source {
    /// Keeps a tile's bytes. One already kept is left as it is.
    fn put(&self, tile: &str, bytes: &[u8]) -> Result<(), String>;
}

/// In memory, for tests.
#[derive(Default)]
pub struct MemoryRemote(Mutex<Vec<(String, Vec<u8>)>>);

impl Source for MemoryRemote {
    fn list(&self) -> Result<Vec<String>, String> {
        Ok(lock(&self.0).iter().map(|(name, _)| name.clone()).collect())
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(lock(&self.0).iter().find(|(held, _)| held == name).map(|(_, bytes)| bytes.clone()))
    }
    fn since(&self, after: Option<&str>, _: Option<&Interest>) -> Result<Tail, String> {
        let names = self.list()?;
        let from = after.and_then(|n| n.parse::<usize>().ok()).filter(|n| *n <= names.len());
        let up_to = Some(names.len().to_string());
        Ok(Tail { names: names[from.unwrap_or(0)..].to_vec(), up_to, whole: from.is_none(), takes: Takes::Unsaid })
    }
}

impl Remote for MemoryRemote {
    fn put(&self, tile: &str, bytes: &[u8]) -> Result<(), String> {
        let mut held = lock(&self.0);
        if held.iter().all(|(name, _)| name != tile) {
            held.push((tile.to_owned(), bytes.to_vec()));
        }
        Ok(())
    }
}
