//! Copies of a sealed log with its keys, in a store that is not trusted: a folder, a disk or a server. The
//! log's tiles never change, so each is kept once. The keys are on sheets like those of a mailbox. Each call of
//! [`Log::back_up`] adds a **generation**, a list of the tiles and sheets that it stands for.
//!
//! A generation has no key that was destroyed or had moved on when it was made. Older ones may, and are taken away after
//! 31 days, so that is how long something that was erased can still be got back, by mistake or on purpose. A receipt for an
//! erasure says so ([`receipt_of`](crate::receipt_of)).
//!
//! The store sees how many tiles, sheets and generations there are, their sizes, and when each generation was made.
//!
//! `backup.ts` in `@cosys/penlog` writes the same bytes, and `vectors/backup.json` holds both to it.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::log::{Log, LogError, Pulled};
use crate::mailbox::{is_sheet, is_tile, read_sheet, write_sheet, Cover, Keeper, ON_A_SHEET, SHEET};
use crate::remote::Source;
use crate::sealed::Key;
use crate::signed::hex;
use crate::tile::Tile;
use crate::vault::Keys;

/// How many days a backup may keep what was erased, unless it is told otherwise.
pub const BACKUP_DAYS: u32 = 31;
const DAY: u64 = 24 * 60 * 60 * 1000;

/// What a generation stands for.
struct Generation {
    /// When it was made, in milliseconds.
    at: u64,
    /// The ids of its tiles, in the order they came.
    tiles: Vec<String>,
    /// The names of its sheets of keys.
    sheets: Vec<String>,
}

impl Generation {
    /// With its fields in the order in which both languages write them.
    fn to_text(&self) -> String {
        format!(r#"{{"at":{},"tiles":{},"sheets":{}}}"#, self.at, json!(self.tiles), json!(self.sheets))
    }
    fn from_text(text: &[u8]) -> Option<Generation> {
        let said: Value = serde_json::from_slice(text).ok()?;
        let list = |of: &str| said[of].as_array()?.iter().map(|x| x.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>();
        Some(Generation { at: said["at"].as_u64()?, tiles: list("tiles")?, sheets: list("sheets")? })
    }
}

/// What a call of [`Log::back_up`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BackedUp {
    /// Tiles that were new to it.
    pub tiles: usize,
    /// Keys that are in the new generation.
    pub keys: usize,
    /// Keys that the last generation had and this one does not, since they were destroyed or moved on.
    pub dropped: usize,
    /// Old generations that were taken away.
    pub ended: usize,
}

/// What a generation holds, once all of it was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Checked {
    pub at: u64,
    pub tiles: usize,
    pub keys: usize,
}

/// What a generation gave to a log.
#[derive(Debug)]
pub struct Restored {
    pub at: u64,
    pub pulled: Pulled,
    /// Keys that came in.
    pub keys: usize,
}

/// Where a log is backed up to, and the key that seals it. Keep that key where the devices are not: on paper, or with
/// somebody else. Whoever has it and the store can read everything.
///
/// One program at a time may back up to a store.
pub struct Backup<'k> {
    keeper: &'k dyn Keeper,
    tiles: Cover,
    sheets: Cover,
    generations: Cover,
    days: u32,
}

fn failed(why: impl Into<String>) -> LogError {
    LogError::Remote(why.into())
}
fn time_of(name: &str) -> Option<u64> {
    let (at, rest) = name.strip_prefix("g-")?.split_once('-')?;
    let whole = at.len() == 14 && is_tile(rest) && at.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    u64::from_str_radix(at, 16).ok().filter(|_| whole)
}
/// The names of generations, each with its time, the oldest first.
fn generations_in<'n>(names: impl IntoIterator<Item = &'n String>) -> Vec<(String, u64)> {
    let mut out: Vec<(String, u64)> = names.into_iter().filter_map(|name| Some((name.clone(), time_of(name)?))).collect();
    out.sort();
    out
}

impl<'k> Backup<'k> {
    pub fn new(keeper: &'k dyn Keeper, key: &Key) -> Backup<'k> {
        Backup {
            keeper,
            tiles: Cover::new(key, ["backup-names", "backup-nonces", "backup-tiles"]),
            sheets: Cover::new(key, ["backup-sheet-names", "backup-sheet-nonces", "backup-sheets"]),
            generations: Cover::new(key, ["backup-at-names", "backup-at-nonces", "backup-ats"]),
            days: BACKUP_DAYS,
        }
    }
    /// How many days a generation stays once a newer one is there, instead of 31.
    pub fn keeping(self, days: u32) -> Backup<'k> {
        Backup { days, ..self }
    }
    pub fn days(&self) -> u32 {
        self.days
    }

    /// When each generation was made, the oldest first.
    pub fn list(&self) -> Result<Vec<u64>, LogError> {
        Ok(generations_in(&self.names()?).into_iter().map(|(_, at)| at).collect())
    }

    /// Reads all of a generation, the newest when no time is given, and says what it holds. It fails when something is missing
    /// or damaged. A backup that was never read is a hope: call this now and then.
    pub fn check(&self, at: Option<u64>) -> Result<Checked, LogError> {
        let g = self.generation(at)?;
        for id in &g.tiles {
            self.tile(&self.tiles.name(id)).map_err(failed)?.ok_or_else(|| failed(format!("the backup lacks tile {id}")))?;
        }
        let mut keys = 0;
        for name in &g.sheets {
            keys += self.sheet(name)?.len();
        }
        Ok(Checked { at: g.at, tiles: g.tiles.len(), keys })
    }

    fn names(&self) -> Result<Vec<String>, LogError> {
        self.keeper.list().map_err(LogError::Remote)
    }
    fn put(&self, there: &HashSet<String>, cover: &Cover, name: &str, bytes: &[u8]) -> Result<(), LogError> {
        if there.contains(name) {
            return Ok(());
        }
        cover.seal(name, bytes).and_then(|sealed| self.keeper.put(name, &sealed)).map_err(LogError::Remote)
    }
    fn generation(&self, at: Option<u64>) -> Result<Generation, LogError> {
        let all = generations_in(&self.names()?);
        let found = all.iter().rev().find(|(_, made)| at.is_none_or(|at| at == *made));
        let Some((name, _)) = found else {
            return Err(failed(at.map_or("there is no backup here".to_owned(), |at| format!("there is no backup of {at}"))));
        };
        self.read(name)?.ok_or_else(|| failed("this backup is damaged, or was made with another key"))
    }
    fn newest_that_opens(&self, names: &[(String, u64)]) -> Result<Option<Generation>, LogError> {
        for (name, _) in names.iter().rev() {
            if let Some(g) = self.read(name)? {
                return Ok(Some(g));
            }
        }
        if names.is_empty() { Ok(None) } else { Err(failed("the backups here are damaged, or were made with another key")) }
    }
    fn read(&self, name: &str) -> Result<Option<Generation>, LogError> {
        let sealed = self.keeper.get(name).map_err(LogError::Remote)?;
        Ok(sealed.and_then(|sealed| self.generations.open(name, &sealed)).and_then(|text| Generation::from_text(&text)))
    }
    fn tile(&self, name: &str) -> Result<Option<Zeroizing<Vec<u8>>>, String> {
        let Some(sealed) = self.keeper.get(name)? else { return Ok(None) };
        self.tiles.open(name, &sealed).map(Some).ok_or_else(|| format!("{name} in the backup is damaged"))
    }
    fn sheet_if_whole(&self, name: &str) -> Result<Option<Keys>, LogError> {
        let sealed = self.keeper.get(name).map_err(LogError::Remote)?;
        Ok(sealed.and_then(|sealed| self.sheets.open(name, &sealed)).and_then(|sheet| read_sheet(&sheet)))
    }
    fn sheet(&self, name: &str) -> Result<Keys, LogError> {
        self.sheet_if_whole(name)?.ok_or_else(|| failed(format!("{name} in the backup is damaged or missing")))
    }

    /// Takes away the generations that are too old, and what only they stood for. The one just made always stays.
    fn end(&self, now: u64, made: &str) -> Result<usize, LogError> {
        let all = self.names()?;
        let before = now.saturating_sub(u64::from(self.days) * DAY);
        let (old, rest): (Vec<_>, Vec<_>) = generations_in(&all).into_iter().partition(|(name, at)| name != made && *at < before);
        for (name, _) in &old {
            self.keeper.remove(name).map_err(LogError::Remote)?;
        }
        let mut used = HashSet::new();
        for (name, _) in &rest {
            // What one that does not open stands for is not known, so nothing more is taken away until it has ended.
            let Some(g) = self.read(name)? else { return Ok(old.len()) };
            used.extend(g.tiles.iter().map(|id| self.tiles.name(id)).chain(g.sheets));
        }
        for name in all.iter().filter(|name| (is_tile(name) || is_sheet(name)) && !used.contains(*name)) {
            self.keeper.remove(name).map_err(LogError::Remote)?;
        }
        Ok(old.len())
    }
}

/// The tiles of one generation, to pull from.
struct Kept<'b>(&'b Backup<'b>, Vec<String>);

impl Source for Kept<'_> {
    fn name_of(&self, tile: &str) -> String {
        self.0.tiles.name(tile)
    }
    fn list(&self) -> Result<Vec<String>, String> {
        Ok(self.1.clone())
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        Ok(self.0.tile(name)?.map(|tile| tile.to_vec()))
    }
}

impl Log {
    /// Puts a copy of this log with its keys in `backup`, and takes away the copies there that are older than it keeps. `at` is the
    /// time now, in milliseconds. Only what is new is written. Safe to repeat, and to stop halfway.
    ///
    /// Something that was erased can be got back from older copies for as long as `backup.days()` after the next call, so call it
    /// each day, or at least when something was erased.
    pub fn back_up(&self, backup: &Backup, at: u64) -> Result<BackedUp, LogError> {
        if at >= 1 << 53 {
            return Err(failed("a backup needs the time in milliseconds"));
        }
        let all = backup.names()?;
        let there: HashSet<String> = all.iter().cloned().collect();
        let last = backup.newest_that_opens(&generations_in(&all))?;
        let (tiles, sheets) = last.map(|g| (g.tiles, g.sheets)).unwrap_or_default();

        let mut tiles: Vec<String> = tiles.into_iter().filter(|id| there.contains(&backup.tiles.name(id))).collect();
        let has: HashSet<&str> = tiles.iter().map(String::as_str).collect();
        let added = self.unsent(|id| has.contains(id))?;
        for tile in &added {
            backup.put(&there, &backup.tiles, &backup.tiles.name(&tile.id), &tile.bytes)?;
        }
        tiles.extend(added.iter().map(|tile| tile.id.clone()));

        // A key goes only when the log knows that it was destroyed or moved on. A log that is new, or that lost its vault, holds
        // none, and would otherwise empty the backup that it is to be restored from.
        let closed = self.closed_steps()?;
        let (mut kept, mut names, mut loose, mut dropped) = (HashSet::new(), Vec::new(), Keys::new(), 0);
        for name in sheets.into_iter().filter(|name| there.contains(name)) {
            // One that is damaged opens nothing any more. What this log holds of it is written again.
            let Some(mut keys) = backup.sheet_if_whole(&name)? else { continue };
            let gone = self.gone(&keys.keys().filter(|step| closed.contains(*step)).cloned().collect::<Vec<_>>())?.gone;
            dropped += gone.len();
            if gone.is_empty() && keys.len() == ON_A_SHEET {
                kept.extend(keys.into_keys());
                names.push(name);
                continue;
            }
            for step in &gone {
                keys.remove(step);
            }
            loose.extend(keys);
        }
        let mine: Vec<Arc<Tile>> = self.unsent(|_| false)?;
        loose.extend(self.keys_in(mine.iter().map(|tile| &**tile))?.into_iter().filter(|(step, _)| !kept.contains(step)));
        let keys = kept.len() + loose.len();
        let loose: Vec<(String, Key)> = loose.into_iter().collect();
        for some in loose.chunks(ON_A_SHEET) {
            let sheet = write_sheet(&some.iter().cloned().collect()).ok_or(LogError::Damaged)?;
            let name = format!("{SHEET}{}", backup.sheets.name(&hex(&Sha256::digest(&*sheet))));
            backup.put(&there, &backup.sheets, &name, &sheet)?;
            names.push(name);
        }

        // Last, so that a backup that is cut short leaves the one before it whole.
        names.sort();
        let text = Generation { at, tiles, sheets: names }.to_text();
        let name = format!("g-{at:014x}-{}", backup.generations.name(&text));
        backup.put(&there, &backup.generations, &name, text.as_bytes())?;
        let ended = backup.end(at, &name)?;
        Ok(BackedUp { tiles: added.len(), keys, dropped, ended })
    }

    /// Takes in the records and keys of a backup, the newest when no time is given. What this log holds already stays. A key that was
    /// destroyed here is not taken, unless a report of a stolen key refused the erasure. The key that signs is in no
    /// backup, and neither are files that are kept beside the log.
    pub fn restore(&self, backup: &Backup, at: Option<u64>) -> Result<Restored, LogError> {
        let g = backup.generation(at)?;
        let names = g.tiles.iter().map(|id| backup.tiles.name(id)).collect();
        let pulled = self.pull(&Kept(backup, names), None)?;
        let mut keys = 0;
        for name in &g.sheets {
            keys += self.accept(&backup.sheet(name)?)?.taken;
        }
        Ok(Restored { at: g.at, pulled, keys })
    }
}

/// A folder to back a log up to, such as one on another disk. Each thing is a file. One is only ever there whole, also
/// when the power goes.
pub struct Folder(PathBuf);

impl Folder {
    pub fn new(path: impl Into<PathBuf>) -> Folder {
        Folder(path.into())
    }
    fn at(&self, name: &str) -> Result<PathBuf, String> {
        if is_file_name(name) { Ok(self.0.join(name)) } else { Err(format!("{name} is no name of a file here")) }
    }
}

fn is_file_name(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'z' | b'-'))
}
fn found<T>(result: std::io::Result<T>) -> Result<Option<T>, String> {
    match result {
        Ok(x) => Ok(Some(x)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}
fn write_whole(folder: &Path, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    fs::create_dir_all(folder)?;
    let half = path.with_extension("half");
    let mut file = File::create(&half)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&half, path)?;
    // The name is in the folder, which has to reach the disk as well. Windows opens no folder, and keeps the order itself.
    if cfg!(windows) { Ok(()) } else { File::open(folder)?.sync_all() }
}

impl Keeper for Folder {
    fn list(&self) -> Result<Vec<String>, String> {
        let Some(entries) = found(fs::read_dir(&self.0))? else { return Ok(Vec::new()) };
        let names = entries.map(|entry| entry.map(|entry| entry.file_name().into_string().ok())).collect::<Result<Vec<_>, _>>();
        Ok(names.map_err(|e| e.to_string())?.into_iter().flatten().filter(|name| is_file_name(name)).collect())
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        found(fs::read(self.at(name)?))
    }
    fn has(&self, name: &str) -> Result<bool, String> {
        self.at(name)?.try_exists().map_err(|e| e.to_string())
    }
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        if self.has(name)? {
            return Ok(());
        }
        write_whole(&self.0, &self.at(name)?, bytes).map_err(|e| e.to_string())
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        found(fs::remove_file(self.at(name)?)).map(drop)
    }
}
