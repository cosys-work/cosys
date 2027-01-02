//! Backups, and the receipt for an erasure. `backup.test.ts` does the same and wrote `vectors/backup.json`.

use std::cell::Cell;
use std::collections::BTreeSet;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use cosys_penlog::*;
use serde_json::{json, Value};

const DAY: u64 = 24 * 60 * 60 * 1000;

fn key() -> Key {
    Key::from_bytes([8; 32])
}
fn author(n: u8) -> String {
    MemorySigner::from_secret([n; 32]).author().iter().map(|b| format!("{b:02x}")).collect()
}
fn note(stamp: i64, refs: Vec<Relation>) -> Draft {
    Draft { concept: "note@1".into(), stamp, entity: format!("t:{stamp}"), refs, body: json!({ "n": stamp }) }
}

struct One(Log);
impl One {
    fn new(n: u8) -> One {
        let paper = author(2);
        let stolen = StolenKeys::new(move |r| if r.author == paper { Verdict::Yes } else { Verdict::No("may not report".into()) });
        let kinds = [RecordKind::of::<Value>("note@1").unwrap(), erasure_receipt().unwrap()];
        One(Log::open(Parts {
            engine: Box::<MemoryEngine>::default(),
            vault: Box::<MemoryVault>::default(),
            door: Box::new(Kinds::new(kinds, |_: &Record| Verdict::Yes).unwrap().with_stolen(stolen.into())),
            signer: Some(Box::new(MemorySigner::from_secret([n; 32]))),
            interest: None,
        })
        .unwrap())
    }
    fn save(&self, n: i64) -> String {
        self.0.append(&[note(n, vec![])]).unwrap().remove(0)
    }
    fn read(&self) -> Vec<i64> {
        let rows = self.0.scan(&Scan { concepts: Some(vec!["note@1".into()]), ..Scan::default() }).unwrap();
        let mut out: Vec<i64> = rows.into_iter().filter(|r| r.content == Content::Open).map(|r| r.record.stamp).collect();
        out.sort_unstable();
        out
    }
}

#[test]
fn it_reads_and_writes_the_same_backup_as_the_other_implementation() {
    let kept: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/backup.json")).unwrap();
    let keeper = MemoryKeeper::default();
    let store = kept["store"].as_object().unwrap();
    for (name, bytes) in store {
        keeper.put(name, &STANDARD.decode(bytes.as_str().unwrap()).unwrap()).unwrap();
    }
    let backup = Backup::new(&keeper, &key());
    let d = One::new(2);
    d.0.restore(&backup, None).unwrap();
    assert_eq!(json!(d.read()), kept["reads"]);
    d.0.back_up(&backup, kept["at"].as_u64().unwrap() + 1).unwrap();
    let names: Vec<String> = keeper.list().unwrap().into_iter().filter(|name| !store.contains_key(name)).collect();
    assert_eq!(names, [kept["next"].as_str().unwrap()]);
}

#[test]
fn what_was_erased_is_gone_from_it_once_31_days_are_over() {
    let keeper = MemoryKeeper::default();
    let backup = Backup::new(&keeper, &key());
    let d = One::new(1);
    let (first, _) = (d.save(1), d.save(2));
    assert_eq!(d.0.back_up(&backup, DAY).unwrap(), BackedUp { tiles: 2, keys: 2, dropped: 0, ended: 0 });
    d.0.redact(&[first], 3).unwrap();
    assert_eq!(d.0.back_up(&backup, 2 * DAY).unwrap(), BackedUp { tiles: 1, keys: 1, dropped: 1, ended: 0 });
    assert_eq!(backup.check(None).unwrap(), Checked { at: 2 * DAY, tiles: 3, keys: 1 });
    let other = One::new(1);
    other.0.restore(&backup, Some(DAY)).unwrap();
    assert_eq!(other.read(), [1, 2]);
    d.0.restore(&backup, Some(DAY)).unwrap();
    assert_eq!(d.read(), [2]);
    assert_eq!(d.0.back_up(&backup, 32 * DAY).unwrap().ended, 0);
    assert_eq!(d.0.back_up(&backup, 32 * DAY + 1).unwrap().ended, 1);
    assert_eq!(backup.list().unwrap(), [2 * DAY, 32 * DAY, 32 * DAY + 1]);
    assert_eq!(keeper.list().unwrap().iter().filter(|name| name.starts_with("k-")).count(), 1);
    // A log that has lost everything does not empty it.
    let empty = One::new(1);
    assert_eq!(empty.0.back_up(&backup, 100 * DAY).unwrap(), BackedUp { tiles: 0, keys: 1, dropped: 0, ended: 3 });
    empty.0.restore(&backup, None).unwrap();
    assert_eq!(empty.read(), [2]);
}

#[test]
fn what_a_thief_erased_comes_back_once_the_erasure_is_refused() {
    let keeper = MemoryKeeper::default();
    let backup = Backup::new(&keeper, &key());
    let (d, paper) = (One::new(1), One::new(2));
    let id = d.save(1);
    d.0.back_up(&backup, DAY).unwrap();
    d.0.redact(std::slice::from_ref(&id), 2).unwrap();
    d.0.back_up(&backup, 2 * DAY).unwrap();
    let (mut signed, _) = d.0.signed_by(&author(1)).unwrap();
    signed.remove(&id);
    let refs = report_of(&author(1), &BTreeSet::from([id]), &signed.into_iter().collect()).remove(0);
    paper.0.append(&[Draft { concept: STOLEN_KEY.into(), stamp: 3, entity: String::new(), refs, body: json!({}) }]).unwrap();
    d.0.pull(&paper.0.served(), None).unwrap();
    assert_eq!(d.read(), [0; 0]);
    assert_eq!(d.0.restore(&backup, Some(DAY)).unwrap().keys, 1);
    assert_eq!(d.read(), [1]);
}

/// Lets so many things in before the network goes.
struct Cut(MemoryKeeper, Cell<usize>);
impl Keeper for Cut {
    fn list(&self) -> Result<Vec<String>, String> {
        self.0.list()
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.0.get(name)
    }
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        self.1.set(self.1.get().checked_sub(1).ok_or("no network")?);
        self.0.put(name, bytes)
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        self.0.remove(name)
    }
}

#[test]
fn one_that_is_cut_short_leaves_the_last_whole_and_damage_is_found() {
    let keeper = Cut(MemoryKeeper::default(), Cell::new(usize::MAX));
    let backup = Backup::new(&keeper, &key());
    let d = One::new(1);
    d.save(1);
    d.0.back_up(&backup, DAY).unwrap();
    d.save(2);
    for some in [0, 1, 1] {
        keeper.1.set(some);
        assert!(d.0.back_up(&backup, 2 * DAY).is_err());
        assert_eq!(backup.check(None).unwrap(), Checked { at: DAY, tiles: 1, keys: 1 });
    }
    keeper.1.set(usize::MAX);
    d.0.back_up(&backup, 2 * DAY).unwrap();
    d.0.cut("note@1").unwrap();
    d.0.back_up(&backup, 3 * DAY).unwrap();
    let next = One::new(1);
    next.0.restore(&backup, None).unwrap();
    assert_eq!(next.read(), [1, 2]);
    let sheet = keeper.list().unwrap().into_iter().rfind(|name| name.starts_with("k-")).unwrap();
    keeper.remove(&sheet).unwrap();
    keeper.put(&sheet, &[0; 80]).unwrap();
    assert!(backup.check(None).is_err());
    let other = Backup::new(&keeper, &Key::from_bytes([0; 32]));
    assert!(other.check(None).is_err() && d.0.back_up(&other, 4 * DAY).is_err());
}

#[test]
fn it_can_be_a_folder() {
    let at = std::env::temp_dir().join(format!("penlog-backup-{}", std::process::id()));
    let folder = Folder::new(at.join("to"));
    let backup = Backup::new(&folder, &key());
    assert_eq!(backup.list().unwrap(), [0; 0]);
    let d = One::new(1);
    d.save(1);
    d.0.back_up(&backup, DAY).unwrap();
    std::fs::write(at.join("to/note.half"), "a file that was cut short").unwrap();
    d.save(2);
    assert_eq!(d.0.back_up(&backup, 40 * DAY).unwrap().ended, 1);
    let next = One::new(1);
    next.0.restore(&backup, None).unwrap();
    assert_eq!(next.read(), [1, 2]);
    assert!(folder.get("../x").is_err());
    std::fs::remove_dir_all(at).unwrap();
}

#[test]
fn a_receipt_says_what_is_gone_and_what_remains() {
    let d = One::new(1);
    let (one, two) = (d.save(1), d.save(2));
    let made = Relation { role: MADE_FROM.into(), target: one.clone() };
    d.0.append(&[note(3, vec![made])]).unwrap();
    let ids = [one.clone(), two.clone()];
    assert_eq!(receipt_of(&d.0, &ids, "request", 9, 31).unwrap(), None);
    d.0.redact(std::slice::from_ref(&one), 4).unwrap();
    let to = |r: &Draft, role: &str| -> Vec<String> { r.refs.iter().filter(|x| x.role == role).map(|x| x.target.clone()).collect() };
    let part = receipt_of(&d.0, &ids, "request", 9, 31).unwrap().unwrap();
    assert_eq!(part.body, json!({ "outcome": "partial", "backupDays": 31 }));
    assert_eq!((to(&part, ERASED), to(&part, REMAINS)), (vec![one.clone()], vec![two.clone()]));
    d.0.redact(std::slice::from_ref(&two), 5).unwrap();
    let whole = receipt_of(&d.0, &ids, "request", 9, 0).unwrap().unwrap();
    assert_eq!(whole.body, json!({ "outcome": "complete", "backupDays": 0 }));
    assert_eq!(to(&whole, ANSWERS), ["request"]);
    let other = d.0.erasure(&[one.clone(), "unknown".into()]).unwrap();
    assert_eq!(other, Erasure { erased: vec![one], remains: vec!["unknown".into()] });

    let id = d.0.append(&[whole]).unwrap().remove(0);
    let asker = One::new(2);
    asker.0.pull(&d.0.served(), None).unwrap();
    let rows = asker.0.scan(&Scan { ids: Some(vec![id]), ..Scan::default() }).unwrap();
    assert_eq!((rows[0].content.clone(), rows[0].record.body["outcome"].as_str()), (Content::Open, Some("complete")));
    assert!(d.0.append(&[Draft { body: json!({ "outcome": "gone", "backupDays": 1 }), ..receipt_of(&d.0, &ids, "r", 9, 1).unwrap().unwrap() }]).is_err());
}
