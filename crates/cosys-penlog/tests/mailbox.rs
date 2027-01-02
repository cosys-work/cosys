//! One person's devices level their logs through a mailbox that cannot read them.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::{Arc, Mutex};

use cosys_penlog::*;
use proptest::prelude::*;
use serde_json::{json, Value};

struct Open;
impl Door for Open {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

/// A device of the person: every one signs with the same key.
struct Device {
    log: Log,
    vault: Arc<MemoryVault>,
    reached: Option<Reached>,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The names that a record's own key may have in a vault: its id, and the one it is made under before there is a record.
fn names_of(author: [u8; 32], keys: &Keys) -> Vec<String> {
    keys.iter().flat_map(|(id, key)| [id.clone(), format!("key {} {}", hex(&author), hex(&key.hash()))]).collect()
}

impl Device {
    fn new() -> Device {
        let vault = Arc::new(MemoryVault::default());
        let log = Log::open(Parts {
            engine: Box::new(MemoryEngine::default()),
            vault: Box::new(vault.clone()),
            door: Box::new(Open),
            signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
            interest: None,
        });
        Device { log: log.unwrap(), vault, reached: None }
    }
    fn save(&self, n: i64) -> String {
        let body = json!({ "n": n });
        let draft = Draft { concept: "note@1".into(), stamp: n, entity: "thing:1".into(), refs: vec![], body };
        self.log.append(&[draft]).unwrap().remove(0)
    }
    fn sync(&mut self, keeper: &dyn Keeper) -> Result<Synced, LogError> {
        let done = self.log.sync(&Mailbox::new(keeper, &shared()), self.reached.as_ref())?;
        // As an app keeps it.
        self.reached = Some(Reached::from_json(&done.reached.to_json()).unwrap());
        assert_eq!(self.reached.as_ref(), Some(&done.reached));
        Ok(done)
    }
    fn open_rows(&self) -> BTreeMap<String, Value> {
        let rows = self.log.scan(&Scan { concepts: Some(vec!["note@1".into()]), ..Scan::default() }).unwrap();
        rows.into_iter().filter(|r| r.content == Content::Open).map(|r| (r.record.id, r.record.body)).collect()
    }
}

fn shared() -> Key {
    Key::from_bytes([5; 32])
}
/// Every key that whoever has the shared key can find in the mailbox: a new device takes them all in.
fn found_in(keeper: &dyn Keeper, ids: &[String]) -> usize {
    let mut new = Device::new();
    new.sync(keeper).unwrap();
    new.vault.get(ids).unwrap().len()
}
fn sheets(keeper: &dyn Keeper) -> Vec<String> {
    keeper.list().unwrap().into_iter().filter(|name| name.starts_with("k-")).collect()
}

#[test]
fn two_devices_come_to_read_the_same_and_ask_only_for_what_is_new() {
    let (keeper, mut desktop, mut phone) = (MemoryKeeper::default(), Device::new(), Device::new());
    for n in 0..5 {
        desktop.save(n);
    }
    phone.save(10);
    assert_eq!(desktop.sync(&keeper).unwrap().sent, 5);
    let first = phone.sync(&keeper).unwrap();
    assert_eq!((first.pulled.taken, first.keys, first.sent), (5, 5, 1));
    let back = desktop.sync(&keeper).unwrap();
    assert_eq!((back.pulled.taken, back.keys, back.sent), (1, 1, 0));
    assert_eq!(desktop.open_rows().len(), 6);
    assert_eq!(desktop.open_rows(), phone.open_rows());
    for device in [&mut desktop, &mut phone] {
        let again = device.sync(&keeper).unwrap();
        assert_eq!((again.pulled.taken, again.keys, again.sent), (0, 0, 0));
        assert!(again.pulled.refused.is_empty());
    }
}

#[test]
fn a_redaction_takes_the_key_out_of_the_mailbox_and_off_every_device() {
    let (keeper, mut desktop, mut phone) = (MemoryKeeper::default(), Device::new(), Device::new());
    desktop.log.append(&(0..3).map(|n| Draft { concept: "note@1".into(), stamp: n, entity: "thing:1".into(), refs: vec![], body: json!({ "n": n }) }).collect::<Vec<_>>()).unwrap();
    let ids: Vec<String> = desktop.open_rows().into_keys().collect();
    desktop.sync(&keeper).unwrap();
    phone.sync(&keeper).unwrap();
    let before = sheets(&keeper);
    let names = names_of(MemorySigner::from_secret([1; 32]).author(), &desktop.log.keys(&ids[..1]).unwrap());
    assert_eq!(desktop.vault.get(&names).unwrap().len(), 1);
    phone.log.redact(&ids[..1], 9).unwrap();
    phone.sync(&keeper).unwrap();
    let after = sheets(&keeper);
    assert_eq!((before.len(), after.len()), (1, 1));
    assert_ne!(before, after);
    desktop.sync(&keeper).unwrap();
    assert!(desktop.vault.get(&names).unwrap().is_empty());
    assert_eq!(desktop.open_rows().len(), 2);
    assert_eq!(found_in(&keeper, &ids), 2);
    // With nothing left to say, a sheet goes.
    desktop.log.redact(&ids[1..], 10).unwrap();
    desktop.sync(&keeper).unwrap();
    assert!(sheets(&keeper).is_empty());
}

#[test]
fn a_key_that_moved_on_is_found_under_its_new_name() {
    let (keeper, mut desktop) = (MemoryKeeper::default(), Device::new());
    let id = desktop.save(1);
    desktop.sync(&keeper).unwrap();
    let me: String = MemorySigner::from_secret([1; 32]).author().iter().map(|b| format!("{b:02x}")).collect();
    for stamp in [2, 3] {
        desktop.log.move_to(std::slice::from_ref(&id), stamp, Some(&me)).unwrap();
        desktop.sync(&keeper).unwrap();
        let mut phone = Device::new();
        phone.sync(&keeper).unwrap();
        assert_eq!(phone.open_rows(), desktop.open_rows());
        assert_eq!(phone.open_rows().len(), 1);
        assert_eq!(sheets(&keeper).len(), 1);
    }
}

#[test]
fn a_mailbox_belongs_to_one_person_and_junk_in_it_stops_nothing() {
    let (keeper, mut desktop, mut phone) = (MemoryKeeper::default(), Device::new(), Device::new());
    assert!(Mailbox::new(&keeper, &shared()).claim().unwrap());
    assert!(Mailbox::new(&keeper, &shared()).claim().unwrap());
    assert!(!Mailbox::new(&keeper, &Key::from_bytes([6; 32])).claim().unwrap());
    let (tile, sheet) = ("ab".repeat(32), format!("k-{}", "cd".repeat(32)));
    keeper.put(&tile, b"junk").unwrap();
    keeper.put(&sheet, b"junk").unwrap();
    keeper.put("_design/x", b"junk").unwrap();
    desktop.save(1);
    desktop.sync(&keeper).unwrap();
    let got = phone.sync(&keeper).unwrap();
    let refused: Vec<&String> = got.pulled.refused.iter().map(|(name, _)| name).collect();
    assert_eq!(refused, [&tile, &sheet]);
    assert_eq!(phone.open_rows().len(), 1);
}

#[test]
fn the_mailbox_shows_nothing_of_the_log() {
    let (keeper, mut desktop) = (MemoryKeeper::default(), Device::new());
    let id = desktop.save(1);
    desktop.sync(&keeper).unwrap();
    let key = *desktop.log.keys(std::slice::from_ref(&id)).unwrap()[&id].as_bytes();
    let raw: Vec<u8> = (0..32).map(|i| u8::from_str_radix(&id[i * 2..i * 2 + 2], 16).unwrap()).collect();
    for name in keeper.list().unwrap() {
        let bytes = keeper.get(&name).unwrap().unwrap();
        for secret in [&b"note@1"[..], &key, id.as_bytes(), &raw] {
            assert!(!bytes.windows(secret.len()).any(|w| w == secret));
        }
        assert!(!name.contains(&id));
    }
}

/// Stops after so many requests, as a phone that loses its network does.
struct Cut<'k>(&'k MemoryKeeper, AtomicIsize);
impl Cut<'_> {
    fn go(&self) -> Result<(), String> {
        if self.1.fetch_sub(1, Ordering::Relaxed) > 0 { Ok(()) } else { Err("no network".into()) }
    }
}
impl Keeper for Cut<'_> {
    fn list(&self) -> Result<Vec<String>, String> {
        self.go()?;
        self.0.list()
    }
    fn since(&self, after: Option<&str>) -> Result<Tail, String> {
        self.go()?;
        self.0.since(after)
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.go()?;
        self.0.get(name)
    }
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        self.go()?;
        self.0.put(name, bytes)
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        self.go()?;
        self.0.remove(name)
    }
}

/// The desktop left a sheet of keys and stopped before the records. The phone, which had to take a redacted key out of that
/// sheet, once counted the smaller one as read, and never had the key that was left in it.
#[test]
fn a_key_that_came_before_its_record_is_taken_from_a_sheet_that_was_made_smaller() {
    // The desktop's sync stops at each request in turn.
    for stop in 0..12 {
        let (keeper, mut desktop, mut phone) = (MemoryKeeper::default(), Device::new(), Device::new());
        let first = desktop.save(1);
        desktop.sync(&keeper).unwrap();
        phone.sync(&keeper).unwrap();
        desktop.save(2);
        desktop.log.cut("note@1").unwrap();
        phone.log.redact(&[first], 3).unwrap();
        let _ = desktop.sync(&Cut(&keeper, AtomicIsize::new(stop)));
        for _ in 0..2 {
            phone.sync(&keeper).unwrap();
            desktop.sync(&keeper).unwrap();
        }
        assert_eq!((stop, phone.open_rows().len(), desktop.open_rows().len()), (stop, 1, 1));
        let quiet = phone.sync(&keeper).unwrap();
        assert_eq!((quiet.pulled.taken, quiet.keys, quiet.sent), (0, 0, 0));
    }
}

/// 0.3.0 could count a sheet as read with a key in it that it never took. A device that is left so gets the key when it syncs once
/// without what it had kept of the mailbox.
#[test]
fn a_device_that_missed_a_key_gets_it_by_reading_the_mailbox_from_the_start() {
    let (keeper, mut desktop, mut phone) = (MemoryKeeper::default(), Device::new(), Device::new());
    let first = desktop.save(1);
    desktop.sync(&keeper).unwrap();
    phone.sync(&keeper).unwrap();
    desktop.save(2);
    desktop.log.cut("note@1").unwrap();
    phone.log.redact(&[first], 3).unwrap();
    // It leaves the keys and stops before the tile.
    assert!(desktop.sync(&Cut(&keeper, AtomicIsize::new(3))).is_err());
    phone.sync(&keeper).unwrap();
    let mut as_before = phone.reached.take().unwrap();
    assert!(!as_before.sheets.is_empty());
    as_before.known.append(&mut as_before.sheets);
    phone.reached = Some(as_before);
    for _ in 0..2 {
        desktop.sync(&keeper).unwrap();
        phone.sync(&keeper).unwrap();
    }
    assert_eq!((phone.open_rows().len(), desktop.open_rows().len()), (0, 1));
    phone.reached = None;
    phone.sync(&keeper).unwrap();
    assert_eq!(phone.open_rows(), desktop.open_rows());
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 40, ..ProptestConfig::default() })]

    /// Three devices save, redact, cut and sync in any order, and any sync may stop at any request. Once each has
    /// synced to the end, all read what was saved and not redacted, and no redacted key is left anywhere.
    #[test]
    fn devices_end_level_in_any_order_and_after_any_stop(steps in prop::collection::vec((0..3usize, 0..5u8, 0..12isize), 1..40)) {
        let keeper = MemoryKeeper::default();
        let mut devices = [Device::new(), Device::new(), Device::new()];
        let (mut saved, mut erased, mut names) = (Vec::new(), Vec::new(), Vec::new());
        for (n, (who, what, some)) in steps.into_iter().enumerate() {
            let device = &mut devices[who];
            match what {
                0 | 1 => saved.push(device.save(n as i64)),
                2 => {
                    let open: Vec<String> = device.open_rows().into_keys().collect();
                    if let Some(id) = open.get(some as usize % open.len().max(1)) {
                        let keys = device.log.keys(std::slice::from_ref(id)).unwrap();
                        names.extend(names_of(MemorySigner::from_secret([1; 32]).author(), &keys));
                        device.log.redact(std::slice::from_ref(id), n as i64).unwrap();
                        erased.push(id.clone());
                    }
                }
                3 => device.log.cut("note@1").unwrap(),
                // A sync that came to the end left everything there, whatever it looked at.
                _ => if device.sync(&Cut(&keeper, AtomicIsize::new(some))).is_ok() {
                    prop_assert_eq!(device.log.push(&Mailbox::new(&keeper, &shared())), Ok(0));
                },
            }
        }
        for _ in 0..3 {
            for device in &mut devices {
                device.sync(&keeper).unwrap();
            }
        }
        let left = saved.iter().filter(|id| !erased.contains(id)).count();
        for device in &devices {
            prop_assert_eq!(device.open_rows().len(), left);
            prop_assert!(device.vault.get(&names).unwrap().is_empty());
        }
        prop_assert_eq!(found_in(&keeper, &saved), left);
        let quiet = devices[0].sync(&keeper).unwrap();
        prop_assert_eq!((quiet.pulled.taken, quiet.keys, quiet.sent), (0, 0, 0));
    }
}

/// As a backup of the mailbox would bring it back, without the last that a device left.
struct Older(MemoryKeeper, AtomicIsize);
impl Keeper for Older {
    fn list(&self) -> Result<Vec<String>, String> {
        self.1.fetch_add(1, Ordering::Relaxed);
        self.0.list()
    }
    fn since(&self, after: Option<&str>) -> Result<Tail, String> {
        self.0.since(after)
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.0.get(name)
    }
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        self.0.put(name, bytes)
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        self.0.remove(name)
    }
}

#[test]
fn a_sync_looks_only_at_what_came_and_still_fills_a_mailbox_that_lost_something() {
    let (keeper, mut desktop) = (Older(MemoryKeeper::default(), AtomicIsize::new(0)), Device::new());
    let here = |device: &Device| device.log.push(&Mailbox::new(&keeper.0, &shared())).unwrap();
    for n in 0..5 {
        desktop.save(n);
        assert_eq!(desktop.sync(&keeper).unwrap().sent, 1);
    }
    let listed = keeper.1.load(Ordering::Relaxed);
    assert_eq!(desktop.sync(&keeper).unwrap().sent, 0);
    assert_eq!(keeper.1.load(Ordering::Relaxed), listed);
    // What came from elsewhere is left there too.
    let (phone, tiles) = (Device::new(), MemoryRemote::default());
    phone.save(9);
    phone.log.push(&tiles).unwrap();
    desktop.log.pull(&tiles, None).unwrap();
    assert_eq!(desktop.sync(&keeper).unwrap().sent, 1);
    // The last that came is gone: seen at once.
    let tile = |keeper: &Older, at: usize| keeper.0.list().unwrap().into_iter().filter(|name| !name.starts_with("k-")).nth(at).unwrap();
    keeper.0.remove(&tile(&keeper, 2)).unwrap();
    keeper.0.remove(&tile(&keeper, 4)).unwrap();
    assert_eq!(desktop.sync(&keeper).unwrap().sent, 2);
    assert_eq!(here(&desktop), 0);
    // An earlier one is gone: seen within a hundred calls.
    keeper.0.remove(&tile(&keeper, 1)).unwrap();
    let sent: usize = (0..100).map(|_| desktop.sync(&keeper).unwrap().sent).sum();
    assert_eq!((sent, here(&desktop)), (1, 0));
    // What an earlier version kept is read, and the mailbox compared whole once.
    let mut old = desktop.reached.as_ref().unwrap().to_json();
    for name in ["left", "mark", "sinceWhole"] {
        old.as_object_mut().unwrap().remove(name).unwrap();
    }
    desktop.reached = Some(Reached::from_json(&old).unwrap());
    keeper.0.remove(&tile(&keeper, 1)).unwrap();
    assert_eq!(desktop.sync(&keeper).unwrap().sent, 1);
}

#[test]
fn an_erasure_reads_only_the_sheets_that_it_changes() {
    struct Reads(MemoryKeeper, AtomicIsize);
    impl Keeper for Reads {
        fn list(&self) -> Result<Vec<String>, String> {
            self.0.list()
        }
        fn since(&self, after: Option<&str>) -> Result<Tail, String> {
            self.0.since(after)
        }
        fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
            self.1.fetch_add(name.starts_with("k-") as isize, Ordering::Relaxed);
            self.0.get(name)
        }
        fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
            self.0.put(name, bytes)
        }
        fn remove(&self, name: &str) -> Result<(), String> {
            self.0.remove(name)
        }
    }
    /// As a log that was written before it noted what is on a sheet.
    struct Unnoted(MemoryEngine);
    impl Engine for Unnoted {
        fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
            let read = self.0.read(keys)?;
            Ok(keys.iter().zip(read).map(|(key, found)| found.filter(|_| !key.starts_with("h/"))).collect())
        }
        fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
            self.0.range(prefix)
        }
        fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
            let kept: Vec<Entry> = entries.iter().filter(|(key, _)| !key.starts_with("h/")).cloned().collect();
            self.0.write(&kept)
        }
    }
    let vault = Arc::new(MemoryVault::default());
    let parts = Parts {
        engine: Box::new(Unnoted(MemoryEngine::default())),
        vault: Box::new(vault.clone()),
        door: Box::new(Open),
        signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
        interest: None,
    };
    let mut old = Device { log: Log::open(parts).unwrap(), vault, reached: None };
    let (keeper, mut desktop, mut phone) = (Reads(MemoryKeeper::default(), AtomicIsize::new(0)), Device::new(), Device::new());
    let ids: Vec<String> = (0..6)
        .map(|n| {
            let id = desktop.save(n);
            desktop.sync(&keeper).unwrap();
            id
        })
        .collect();
    phone.sync(&keeper).unwrap();
    old.sync(&keeper).unwrap();
    let copy: Vec<(String, Vec<u8>)> = keeper.0.list().unwrap().into_iter().map(|name| (name.clone(), keeper.0.get(&name).unwrap().unwrap())).collect();
    let reads = |device: &mut Device| {
        keeper.1.store(0, Ordering::Relaxed);
        device.sync(&keeper).unwrap();
        keeper.1.load(Ordering::Relaxed)
    };
    // One that the device left, one that it read, and one that it knows nothing of: that one reads them all.
    for (device, id, read) in [(&mut desktop, &ids[1], 1), (&mut phone, &ids[2], 1), (&mut old, &ids[3], 4)] {
        device.log.redact(std::slice::from_ref(id), 9).unwrap();
        assert_eq!((reads(device), found_in(&keeper.0, std::slice::from_ref(id))), (read, 0));
    }
    reads(&mut phone);
    // Put back as it was, the mailbox has those keys again until a device next syncs.
    for name in keeper.0.list().unwrap() {
        keeper.0.remove(&name).unwrap();
    }
    copy.iter().for_each(|(name, bytes)| keeper.0.put(name, bytes).unwrap());
    assert_eq!(found_in(&keeper.0, &ids), 6);
    phone.sync(&keeper).unwrap();
    assert_eq!(found_in(&keeper.0, &ids), 3);
}

/// A database that answers as CouchDB does, for the statuses that a real one gives rarely.
#[derive(Default)]
struct Scripted(Mutex<Vec<(u16, &'static str)>>, Arc<Mutex<Vec<String>>>);
impl Http for Scripted {
    fn send(&self, method: &str, path: &str, _: Option<&[u8]>) -> Result<(u16, Vec<u8>), String> {
        self.1.lock().unwrap().push(format!("{method} {path}"));
        let (status, body) = self.0.lock().unwrap().remove(0);
        Ok((status, body.into()))
    }
}
fn answering(answers: &[(u16, &'static str)]) -> (Scripted, Arc<Mutex<Vec<String>>>) {
    let asked = Arc::default();
    (Scripted(Mutex::new(answers.to_vec()), Arc::clone(&asked)), asked)
}

#[test]
fn a_couchdb_is_made_when_missing_and_a_lost_point_reads_it_whole() {
    for made in [201, 412] {
        assert!(Couch::open(answering(&[(404, "{}"), (made, "{}")]).0).is_ok());
    }
    assert_eq!(Couch::open(answering(&[(401, "{}")]).0).err().unwrap(), "CouchDB open: 401");
    let (http, asked) = answering(&[(400, "{}"), (200, r#"{"results":[{"id":"a"},{"id":"b","deleted":true}],"last_seq":"2-x"}"#)]);
    let tail = Couch::at(http).since(Some("9-a/b")).unwrap();
    assert_eq!((tail.names, tail.up_to, tail.whole), (vec!["a".to_owned()], Some("2-x".into()), true));
    assert_eq!(*asked.lock().unwrap(), ["GET /_changes?since=9-a%2Fb", "GET /_changes?since=0"]);
    // Another device removed it between the two requests.
    let (http, _) = answering(&[(200, r#"{"_rev":"1-a"}"#), (409, "{}"), (404, "{}")]);
    Couch::at(http).remove("k-1").unwrap();
    let (http, asked) = answering(&[(200, "{}"), (404, "{}"), (500, "{}")]);
    let couch = Couch::at(http);
    assert_eq!([0; 3].map(|_| couch.has("a")), [Ok(true), Ok(false), Err("CouchDB get: 500".into())]);
    assert_eq!(asked.lock().unwrap()[0], "GET /a");
}

/// The same content has the same name and bytes in both languages, so a tile that one device wrote in either is
/// read by the other. `encrypted` in `@cosys/penlog` is held to the same file.
#[test]
fn a_tile_is_sealed_as_the_typescript_package_seals_it() {
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/mailbox.json")).unwrap();
    let text = |name: &str| all[name].as_str().unwrap().to_owned();
    let bytes = |hex: String| -> Vec<u8> { (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect() };
    let keeper = MemoryKeeper::default();
    let mailbox = Mailbox::new(&keeper, &Key::from_bytes(bytes(text("key")).try_into().unwrap()));
    mailbox.put(&text("tile"), &bytes(text("bytes"))).unwrap();
    assert_eq!(mailbox.list().unwrap(), [text("name")]);
    assert_eq!(keeper.get(&text("name")).unwrap().unwrap(), bytes(text("sealed")));
    assert_eq!(mailbox.get(&text("name")).unwrap().unwrap(), bytes(text("bytes")));
}

#[test]
fn a_mailbox_that_was_lost_is_filled_again() {
    let (mut desktop, mut phone) = (Device::new(), Device::new());
    let id = desktop.save(1);
    phone.save(2);
    let old = MemoryKeeper::default();
    for at in [0, 1, 0] {
        [&mut desktop, &mut phone][at].sync(&old).unwrap();
    }
    // The place it had reached fits the new one or not.
    for forget in [true, false] {
        let new = MemoryKeeper::default();
        if forget {
            desktop.reached = None;
        }
        assert_eq!(desktop.sync(&new).unwrap().sent, 2);
        assert_eq!(found_in(&new, std::slice::from_ref(&id)), 1);
        phone.sync(&new).unwrap();
        assert_eq!(phone.open_rows().len(), 2);
    }
}

/// A bucket: listed in pages of two, and written over without a word.
#[derive(Default)]
struct Bucket(Mutex<BTreeMap<String, Vec<u8>>>, Mutex<Vec<String>>);
impl Http for &Bucket {
    fn send(&self, method: &str, path: &str, body: Option<&[u8]>) -> Result<(u16, Vec<u8>), String> {
        self.1.lock().unwrap().push(format!("{method} {path}"));
        let mut held = self.0.lock().unwrap();
        let key = path.strip_prefix("/a%20b/").unwrap_or_default().to_owned();
        Ok(match method {
            "PUT" => {
                held.insert(key, body.unwrap().to_vec());
                (200, vec![])
            }
            "DELETE" => {
                held.remove(&key);
                (204, vec![])
            }
            _ if path.contains("list-type=2&prefix=a%20b%2F") => {
                let from = path.split_once("continuation-token=").map_or(0, |(_, x)| x.split('&').next().unwrap().strip_prefix("t%26").unwrap().parse().unwrap());
                let keys: String = held.keys().skip(from).take(2).map(|k| format!("<Contents><Key>a b/{k}</Key></Contents>")).collect();
                let more = if held.len() > from + 2 { format!("<NextContinuationToken>t&amp;{}</NextContinuationToken>", from + 2) } else { String::new() };
                (200, format!("<ListBucketResult>{keys}{more}</ListBucketResult>").into_bytes())
            }
            _ => held.get(&key).map_or((404, vec![]), |bytes| (200, bytes.clone())),
        })
    }
}

#[test]
fn a_bucket_is_a_mailbox_and_no_sheet_is_read_twice() {
    let bucket = Bucket::default();
    let keeper = S3::at(&bucket, "a b/");
    assert!(Mailbox::new(&keeper, &shared()).claim().unwrap());
    assert!(!Mailbox::new(&keeper, &Key::from_bytes([6; 32])).claim().unwrap());
    let (mut desktop, mut phone) = (Device::new(), Device::new());
    for n in 0..3 {
        desktop.save(n);
        desktop.sync(&keeper).unwrap();
    }
    phone.save(9);
    phone.sync(&keeper).unwrap();
    desktop.sync(&keeper).unwrap();
    assert_eq!(desktop.open_rows().len(), 4);
    assert_eq!(desktop.open_rows(), phone.open_rows());
    // With nothing new, only lists are asked for.
    phone.sync(&keeper).unwrap();
    for device in [&mut desktop, &mut phone] {
        bucket.1.lock().unwrap().clear();
        device.sync(&keeper).unwrap();
        assert!(bucket.1.lock().unwrap().iter().all(|asked| asked.contains("list-type=2")));
    }
    let id = desktop.open_rows().into_keys().next().unwrap();
    desktop.log.redact(std::slice::from_ref(&id), 20).unwrap();
    desktop.sync(&keeper).unwrap();
    phone.sync(&keeper).unwrap();
    assert_eq!((phone.open_rows().len(), found_in(&keeper, &[id])), (3, 0));
}

/// Counts the writes to a vault.
struct Counting(Arc<MemoryVault>, Arc<AtomicIsize>);
impl Vault for Counting {
    fn put(&self, keys: &Keys) -> Result<(), VaultError> {
        self.1.fetch_add(1, Ordering::Relaxed);
        self.0.put(keys)
    }
    fn get(&self, ids: &[String]) -> Result<Keys, VaultError> {
        self.0.get(ids)
    }
    fn destroy(&self, ids: &[String]) -> Result<(), VaultError> {
        self.0.destroy(ids)
    }
}

#[test]
fn the_keys_of_a_share_wait_for_the_vault_once() {
    let mailbox = MemoryKeeper::default();
    let mut old = Device::new();
    for n in 0..20 {
        old.save(n);
        old.sync(&mailbox).unwrap();
    }
    let (held, puts) = (Arc::new(MemoryVault::default()), Arc::new(AtomicIsize::new(0)));
    let log = Log::open(Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(Counting(held.clone(), puts.clone())),
        door: Box::new(Open),
        signer: Some(Box::new(MemorySigner::from_secret([1; 32]))),
        interest: None,
    });
    let mut new = Device { log: log.unwrap(), vault: held, reached: None };
    let done = new.sync(&mailbox).unwrap();
    // Twenty sheets, in one share.
    assert_eq!((done.keys, puts.load(Ordering::Relaxed)), (20, 1));
    assert_eq!(new.open_rows(), old.open_rows());
}

#[test]
fn a_new_device_reads_the_newest_first_while_the_rest_is_on_its_way() {
    let mailbox = MemoryKeeper::default();
    let mut old = Device::new();
    // Three of these are more than one share.
    let wide = "x".repeat(400_000);
    let mut ids = Vec::new();
    for n in 0..9 {
        let draft = Draft { concept: "note@1".into(), stamp: n, entity: "thing:1".into(), refs: vec![], body: json!(wide) };
        ids.extend(old.log.append(&[draft]).unwrap());
        old.sync(&mailbox).unwrap();
    }
    let new = Device::new();
    let mut told = Vec::new();
    let done = new.log.sync_and_tell(&Mailbox::new(&mailbox, &shared()), None, &mut |now| {
        told.push((now, new.open_rows().into_keys().collect::<Vec<_>>()));
    });
    assert_eq!(done.unwrap().keys, 9);
    let (first, read) = &told[0];
    assert!(first.done < 9 && first.of == 9);
    assert!(read.contains(&ids[8]) && !read.contains(&ids[0]));
    assert_eq!(told.last().unwrap().0, Progress { done: 9, of: 9 });
    assert!(told.is_sorted_by_key(|(now, _)| now.done));
    assert_eq!(new.open_rows(), old.open_rows());
}
