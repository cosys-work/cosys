//! Which store holds the log on this computer, and moving the log to another. An app comes with one
//! and lets its owner choose another later. The vault stays where it is: a store holds no record's key.

use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::PathBuf;

use crate::engine::{Engine, EngineError};

/// Everything a log keeps. What says that a tile is held comes last, so a copy cut short claims nothing it lacks.
const KINDS: [&str; 12] = ["t/", "b/", "x/", "f/", "r/", "e/", "l/", "m/", "v/", "n/", "s/", "o/"];

/// Copies a log's whole store into another, a page at a time, and gives how many entries were missing there.
/// Stop writing to the old store first. Safe to repeat after it was cut short: what is there is left, and an
/// entry that differs is refused by name. The old store is not touched.
pub fn copy_store(from: &dyn Engine, to: &dyn Engine) -> Result<usize, EngineError> {
    let mut copied = 0;
    for kind in KINDS {
        let mut after: Option<String> = None;
        loop {
            let page = from.page(kind, after.as_deref())?;
            let Some((last, _)) = page.last() else { break };
            after = Some(last.clone());
            let keys: Vec<String> = page.iter().map(|(k, _)| k.clone()).collect();
            let mut missing = Vec::new();
            for (entry, there) in page.into_iter().zip(to.read(&keys)?) {
                match there {
                    None => missing.push(entry),
                    Some(value) if value == entry.1 => {}
                    Some(_) => return Err(EngineError::Held(entry.0)),
                }
            }
            if !missing.is_empty() {
                to.write(&missing)?;
            }
            copied += missing.len();
        }
    }
    Ok(copied)
}

/// The name of the store in use, in a small file beside it. What a name stands for is the app's to say, and a
/// password belongs in the system's keystore and never in the name.
pub struct Choice(PathBuf);

impl Choice {
    pub fn at(file: impl Into<PathBuf>) -> Self {
        Choice(file.into())
    }

    /// The store chosen, or `None` while it is still the one the app came with. A file that cannot be read is an
    /// error and never `None`: opening the first store by mistake would look as if the records were gone.
    pub fn name(&self) -> Result<Option<String>, EngineError> {
        match fs::read_to_string(&self.0) {
            Ok(text) => match text.strip_suffix('\n') {
                Some(name) if fits(name) => Ok(Some(name.to_owned())),
                _ => Err(EngineError::Unreadable),
            },
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(failed(e)),
        }
    }

    /// Copies the log into the store called `name`, reads both through once more to see that they are the same,
    /// and only then makes it the one in use. Cut short at any point, the old one still is, and it can be done
    /// again. Close the log first and open it on the new store after. The old store keeps what it had, so moving
    /// back later copies only what came since.
    pub fn change(&self, name: &str, from: &dyn Engine, to: &dyn Engine) -> Result<usize, EngineError> {
        if !fits(name) {
            return Err(EngineError::Failed(format!("{name:?} does not name a store")));
        }
        let copied = copy_store(from, to)?;
        if copied > 0 && copy_store(from, to)? > 0 {
            return Err(EngineError::Failed("the log was written to while it was being moved".into()));
        }
        self.keep(name).map_err(failed)?;
        Ok(copied)
    }

    /// A reader finds the old name or the new, whenever the power goes.
    fn keep(&self, name: &str) -> std::io::Result<()> {
        let beside = self.0.with_extension("new");
        let mut file = File::create(&beside)?;
        file.write_all(format!("{name}\n").as_bytes())?;
        file.sync_all()?;
        fs::rename(&beside, &self.0)?;
        // Windows has no folder to sync, and keeps the rename itself.
        #[cfg(unix)]
        File::open(self.0.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(".".as_ref()))?.sync_all()?;
        Ok(())
    }
}

fn fits(name: &str) -> bool {
    (1..=64).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn failed(e: std::io::Error) -> EngineError {
    EngineError::Failed(e.to_string())
}
