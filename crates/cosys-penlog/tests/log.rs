//! The log over every engine: what is saved is read back, an erasure reaches everywhere, no order of arrival
//! matters, and no stop between two steps loses or leaks anything.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use cosys_penlog::*;
use proptest::prelude::*;
use rusqlite::Connection;
use serde_json::{json, Value};
use tempfile::tempdir;

fn signer(n: u8) -> MemorySigner {
    MemorySigner::from_secret([n; 32])
}
fn name(n: u8) -> String {
    signer(n).author().iter().map(|b| format!("{b:02x}")).collect()
}
const ANA: u8 = 1;
const BINA: u8 = 2;

/// Takes what holds a whole number `n`, from anyone.
struct Open;
impl Door for Open {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        content.body["n"].as_i64().map(|_| content).ok_or_else(|| "it has no n".into())
    }
}

fn log(engine: impl Engine + 'static, vault: impl Vault + 'static, who: u8) -> Log {
    log_with(engine, vault, who, Open)
}
fn log_with(engine: impl Engine + 'static, vault: impl Vault + 'static, who: u8, door: impl Door + 'static) -> Log {
    let parts = Parts { engine: Box::new(engine), vault: Box::new(vault), door: Box::new(door), signer: Some(Box::new(signer(who))), interest: None };
    Log::open(parts).unwrap()
}
fn fresh(who: u8) -> Log {
    log(MemoryEngine::default(), MemoryVault::default(), who)
}

fn draft(n: i64) -> Draft {
    Draft { concept: "reading@1".into(), stamp: n, entity: "sensor:sita".into(), refs: vec![], body: json!({ "n": n, "place": "Rooftop" }) }
}
fn from(n: i64, role: &str, target: &str) -> Draft {
    Draft { refs: vec![(role, target).into()], ..draft(n) }
}
fn readings() -> Scan {
    Scan { concepts: Some(vec!["reading@1".into()]), ..Scan::default() }
}
/// What can be read, by id.
fn open_rows(log: &Log) -> BTreeMap<String, Value> {
    let rows = log.scan(&readings()).unwrap();
    rows.into_iter().filter(|r| r.content == Content::Open).map(|r| (r.record.id, r.record.body)).collect()
}
fn content(log: &Log, id: &str) -> Content {
    log.scan(&Scan { ids: Some(vec![id.into()]), ..Scan::default() }).unwrap().remove(0).content
}
fn ids(id: &str) -> [String; 1] {
    [id.to_owned()]
}

/// The screens' copy, in SQLite, as an app would write one.
struct Screens(Connection);
impl Screens {
    fn new(connection: Connection) -> Self {
        connection
            .execute_batch(
                "create table if not exists place (one integer primary key check (one = 1), number integer not null);
                 insert or ignore into place values (1, 0);
                 create table if not exists shown (id text primary key, entity text not null, body text not null);",
            )
            .unwrap();
        Screens(connection)
    }
    fn shown(&self) -> BTreeMap<String, Value> {
        let mut statement = self.0.prepare("select id, body from shown").unwrap();
        let rows = statement.query_map([], |r| Ok((r.get(0)?, r.get::<_, String>(1)?))).unwrap();
        rows.map(|r| r.map(|(id, body)| (id, serde_json::from_str(&body).unwrap())).unwrap()).collect()
    }
}
impl Projection for Screens {
    fn at(&self) -> Result<u64, String> {
        self.0.query_row("select number from place", [], |r| r.get::<_, i64>(0)).map(|n| n as u64).map_err(|e| e.to_string())
    }
    fn apply(&mut self, number: u64, changes: &[Change]) -> Result<(), String> {
        let mut work = || -> rusqlite::Result<()> {
            let tx = self.0.transaction()?;
            for change in changes {
                match change {
                    Change::Show(r) => tx.execute("insert or replace into shown values (?1, ?2, ?3)", (&r.id, &r.entity, r.body.to_string()))?,
                    Change::Hide(id) => tx.execute("delete from shown where id = ?1", [id])?,
                };
            }
            tx.execute("update place set number = ?1", [number as i64])?;
            tx.commit()
        };
        work().map_err(|e| e.to_string())
    }
}

type Stores = (Box<dyn Engine>, Box<dyn Vault>);
type OpenStores = fn(&Path) -> Stores;
fn stores() -> Vec<(&'static str, OpenStores)> {
    vec![
        ("sqlite", |at| {
            let file = |name| Connection::open(at.join(name)).unwrap();
            (Box::new(SqlEngine::on(file("pen.db")).unwrap()), Box::new(SqlVault::on(file("vault.db")).unwrap()))
        }),
        #[cfg(feature = "sqlcipher")]
        ("sqlcipher", |at| {
            let key = Key::from_bytes([9; 32]);
            (Box::new(SqlEngine::open(&at.join("pen.db"), &key).unwrap()), Box::new(SqlVault::open(&at.join("vault.db"), &key).unwrap()))
        }),
        #[cfg(feature = "rocksdb")]
        ("rocksdb", |at| {
            let vault = SqlVault::on(Connection::open(at.join("vault.db")).unwrap()).unwrap();
            (Box::new(RocksEngine::in_folder(&at.join("pen"), &Key::from_bytes([9; 32])).unwrap()), Box::new(vault))
        }),
    ]
}

fn on_disk(at: &Path) -> Vec<u8> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(at).unwrap() {
        let path = entry.unwrap().path();
        out.extend(if path.is_dir() { on_disk(&path) } else { std::fs::read(path).unwrap() });
    }
    out
}
fn holds(bytes: &[u8], what: &[u8]) -> bool {
    bytes.windows(what.len()).any(|w| w == what)
}

#[test]
fn a_log_is_read_back_after_it_was_closed_and_an_erased_key_is_nowhere_on_the_disk() {
    for (engine, open) in stores() {
        let dir = tempdir().unwrap();
        let new = || {
            let (e, v) = open(dir.path());
            log(Arc::<dyn Engine>::from(e), Arc::<dyn Vault>::from(v), ANA)
        };
        let mut first = new();
        let made = first.append(&[draft(1), draft(2), draft(3)]).unwrap();
        let key = first.keys(&ids(&made[0])).unwrap().remove(&made[0]).unwrap();
        for _ in 0..2 {
            assert_eq!(open_rows(&first).len(), 3, "{engine}");
            drop(first);
            first = new();
        }
        let secrets: [&[u8]; 3] = [b"sita", b"Rooftop", b"\"n\":"];
        assert!(secrets.iter().all(|s| !holds(&on_disk(dir.path()), s)), "{engine}");
        if engine != "sqlite" {
            assert!(!holds(&on_disk(dir.path().join(if engine == "rocksdb" { "pen" } else { "" }).as_path()), b"reading"), "{engine}");
        }
        assert_eq!(first.redact(&ids(&made[0]), 4).unwrap().moved, ids(&made[0]));
        assert!(!holds(&on_disk(dir.path()), key.as_bytes()), "{engine}");
        drop(first);
        let again = new();
        assert_eq!(open_rows(&again).keys().cloned().collect::<BTreeSet<_>>(), made[1..].iter().cloned().collect(), "{engine}");
        assert!(matches!(content(&again, &made[0]), Content::Redacted(by) if by.len() == 1), "{engine}");
        again.cut("reading@1").unwrap();
        assert_eq!(open_rows(&again).len(), 2, "{engine}");
    }
}

#[test]
fn the_door_refuses_before_anything_is_written() {
    let (engine, vault) = (Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()));
    let l = log(engine.clone(), vault, ANA);
    let bad = Draft { body: json!({ "place": "x" }), ..draft(1) };
    assert_eq!(l.append(&[draft(1), bad]), Err(LogError::Refused("reading@1".into(), "it has no n".into())));
    assert!(engine.range("").unwrap().is_empty());
}

#[test]
fn content_that_does_not_fit_is_reported_when_its_key_comes_and_is_never_shown() {
    struct Any;
    impl Door for Any {
        fn may_write(&self, _: &Record) -> Verdict {
            Verdict::Yes
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            Ok(content)
        }
    }
    let careless = log_with(MemoryEngine::default(), MemoryVault::default(), BINA, Any);
    let made = careless.append(&[Draft { body: json!("no number"), ..draft(1) }]).unwrap();
    let (remote, mine) = (MemoryRemote::default(), fresh(ANA));
    careless.push(&remote).unwrap();
    assert_eq!(mine.pull(&remote, None).unwrap().taken, 1);
    assert_eq!(content(&mine, &made[0]), Content::Sealed);
    mine.accept(&careless.keys(&made).unwrap()).unwrap();
    assert_eq!(content(&mine, &made[0]), Content::Invalid("it has no n".into()));
    let row = mine.scan(&readings()).unwrap().remove(0);
    assert_eq!((row.record.entity.as_str(), row.record.body), ("", Value::Null));
    let mut screens = Screens::new(Connection::open_in_memory().unwrap());
    mine.follow(&mut screens).unwrap();
    assert!(screens.shown().is_empty());
}

/// Reads a whole `n` and nothing else, or gives another answer each time.
struct Strict(bool);
impl Door for Strict {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        let n = content.body["n"].as_i64().ok_or("it has no n")? + i64::from(self.0);
        Ok(Opened { entity: content.entity.to_lowercase(), body: json!({ "n": n }) })
    }
}

#[test]
fn what_the_door_does_not_read_is_neither_written_nor_shown() {
    let l = log_with(MemoryEngine::default(), MemoryVault::default(), ANA, Strict(false));
    let ids = l.append(&[Draft { entity: "Sita".into(), body: json!({ "n": 1, "more": 2 }), ..draft(1) }]).unwrap();
    let key = l.keys(&ids).unwrap();
    let row = l.scan(&readings()).unwrap().remove(0);
    assert_eq!((row.record.entity.as_str(), &row.record.body), ("sita", &json!({ "n": 1 })));
    // Another device with a door that takes all of it finds no more in it.
    let (remote, other) = (MemoryRemote::default(), fresh(BINA));
    l.push(&remote).unwrap();
    other.pull(&remote, None).unwrap();
    other.accept(&key).unwrap();
    assert_eq!(other.scan(&readings()).unwrap()[0].record.body, json!({ "n": 1 }));

    let engine = Arc::new(MemoryEngine::default());
    let odd = log_with(engine.clone(), MemoryVault::default(), ANA, Strict(true));
    assert!(matches!(odd.append(&[draft(1)]), Err(LogError::Refused(_, why)) if why.contains("the same again")));
    assert!(engine.range("").unwrap().is_empty());
}

#[test]
fn a_record_that_is_not_allowed_yet_waits_and_one_never_allowed_is_refused() {
    /// Bina may write once this is raised.
    struct Grant(Arc<AtomicUsize>);
    impl Door for Grant {
        fn may_write(&self, r: &Record) -> Verdict {
            match (r.author == name(BINA), self.0.load(Ordering::SeqCst)) {
                (true, 0) => Verdict::NotYet,
                (true, 2) => Verdict::No("the grant was refused".into()),
                _ => Verdict::Yes,
            }
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            Ok(content)
        }
    }
    let remote = MemoryRemote::default();
    let bina = fresh(BINA);
    bina.append(&[draft(1)]).unwrap();
    bina.push(&remote).unwrap();
    for (then, taken, refused) in [(1, 1, 0), (2, 0, 1)] {
        let grant = Arc::new(AtomicUsize::new(0));
        let ana = log_with(MemoryEngine::default(), MemoryVault::default(), ANA, Grant(grant.clone()));
        for _ in 0..2 {
            let pulled = ana.pull(&remote, None).unwrap();
            assert_eq!((pulled.taken, pulled.refused.len(), pulled.waiting.len()), (0, 0, 1));
        }
        grant.store(then, Ordering::SeqCst);
        let pulled = ana.pull(&remote, None).unwrap();
        assert_eq!((pulled.taken, pulled.refused.len(), pulled.waiting.len()), (taken, refused, 0));
    }
}

#[test]
fn a_tile_that_was_refused_is_asked_for_again_and_taken_once_it_may_come_in() {
    /// Lets nothing in until a later version of the app does.
    struct Later(Arc<AtomicUsize>);
    impl Door for Later {
        fn may_write(&self, _: &Record) -> Verdict {
            if self.0.load(Ordering::SeqCst) == 0 { Verdict::No("this version does not know it".into()) } else { Verdict::Yes }
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            Ok(content)
        }
    }
    let remote = MemoryRemote::default();
    let bina = fresh(BINA);
    bina.append(&[draft(1)]).unwrap();
    bina.push(&remote).unwrap();
    let version = Arc::new(AtomicUsize::new(0));
    let ana = log_with(MemoryEngine::default(), MemoryVault::default(), ANA, Later(version.clone()));
    let mut place = None;
    for _ in 0..2 {
        let pulled = ana.pull(&remote, place.as_ref()).unwrap();
        let names: Vec<String> = pulled.refused.into_iter().map(|(name, _)| name).collect();
        assert_eq!((pulled.taken, names.len(), pulled.waiting.len()), (0, 1, 0));
        assert_eq!(pulled.place.again, names);
        place = Some(pulled.place);
    }
    version.store(1, Ordering::SeqCst);
    let pulled = ana.pull(&remote, place.as_ref()).unwrap();
    assert_eq!((pulled.taken, pulled.refused, pulled.place.again), (1, vec![], vec![]));
}

#[test]
fn what_arrives_together_is_taken_in_one_write_and_a_record_in_two_tiles_once() {
    let (remote, packed) = (MemoryRemote::default(), MemoryRemote::default());
    let ana = fresh(ANA);
    for n in 0..5 {
        ana.append(&[draft(n)]).unwrap();
    }
    ana.push(&remote).unwrap();
    let small = remote.since(None, None).unwrap().names.len();
    ana.cut("reading@1").unwrap();
    ana.push(&packed).unwrap();
    for tile in packed.since(None, None).unwrap().names {
        remote.put(&tile, &packed.get(&tile).unwrap().unwrap()).unwrap();
    }
    assert!(remote.since(None, None).unwrap().names.len() > small);

    let bina = fresh(BINA);
    let pulled = bina.pull(&remote, None).unwrap();
    assert!(pulled.refused.is_empty());
    assert!(pulled.place.here.unwrap().starts_with("1."));
    bina.accept(&ana.keys(&open_rows(&ana).into_keys().collect::<Vec<_>>()).unwrap()).unwrap();
    assert_eq!(bina.scan(&readings()).unwrap().len(), 5);
    assert_eq!(open_rows(&bina), open_rows(&ana));
    assert_eq!(bina.pull(&remote, None).unwrap().taken, 0);
}

#[test]
fn a_moved_key_closes_the_record_to_all_but_its_new_owner() {
    let (ana, bina, reader) = (fresh(ANA), fresh(BINA), fresh(3));
    let remote = MemoryRemote::default();
    let id = ana.append(&[draft(1)]).unwrap().remove(0);
    let everyone = || {
        for l in [&ana, &bina, &reader] {
            l.push(&remote).unwrap();
        }
        for l in [&ana, &bina, &reader] {
            assert!(l.pull(&remote, None).unwrap().refused.is_empty());
        }
    };
    let reads = || [&ana, &bina, &reader].map(|l| content(l, &id) == Content::Open);
    everyone();
    let old = ana.keys(&ids(&id)).unwrap();
    reader.accept(&old).unwrap();
    assert_eq!(reads(), [true, false, true]);
    assert_eq!(bina.redact(&ids(&id), 2), Err(LogError::NotOwner(id.clone())));

    ana.move_to(&ids(&id), 2, Some(&name(BINA))).unwrap();
    let given = ana.handover(&ids(&id)).unwrap();
    everyone();
    assert_eq!((given.len(), reads()), (1, [false; 3]));
    assert!(matches!(content(&reader, &id), Content::Moved(_)));
    assert_eq!(reader.accept(&old).unwrap(), Accepted { taken: 0, refused: vec![id.clone()] });
    // Without the key, the new owner cannot pass it on and so lose it for all.
    assert_eq!(bina.move_to(&ids(&id), 3, Some(&name(ANA))), Err(LogError::KeyNotHere(id.clone())));
    assert_eq!(bina.accept(&given).unwrap().taken, 1);
    ana.handed(&ids(&id)).unwrap();
    assert!(ana.handover(&ids(&id)).unwrap().is_empty());
    reader.accept(&bina.keys(&ids(&id)).unwrap()).unwrap();
    assert_eq!(reads(), [false, true, true]);
    bina.redact(&ids(&id), 4).unwrap();
    everyone();
    assert_eq!(reads(), [false; 3]);
    assert!([&ana, &bina, &reader].iter().all(|l| l.keys(&ids(&id)).unwrap().is_empty()));
    assert_eq!(bina.move_to(&ids(&id), 5, Some(&name(ANA))), Err(LogError::Redacted(id.clone())));
}

#[test]
fn a_move_that_the_owner_did_not_sign_changes_nothing() {
    /// Lets anyone act for anyone, as a changed program would.
    struct Lawless;
    impl Door for Lawless {
        fn may_write(&self, _: &Record) -> Verdict {
            Verdict::Yes
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            Ok(content)
        }
        fn acts_for(&self, _: &str, _: &str) -> bool {
            true
        }
    }
    let (ana, thief) = (fresh(ANA), log_with(MemoryEngine::default(), MemoryVault::default(), BINA, Lawless));
    let remote = MemoryRemote::default();
    let id = ana.append(&[draft(1)]).unwrap().remove(0);
    ana.push(&remote).unwrap();
    thief.pull(&remote, None).unwrap();
    assert_eq!(thief.redact(&ids(&id), 2).unwrap().moved, ids(&id));
    thief.push(&remote).unwrap();
    assert_eq!(ana.pull(&remote, None).unwrap().taken, 1);
    assert_eq!(content(&ana, &id), Content::Open);
    assert_eq!(ana.keys(&ids(&id)).unwrap().len(), 1);
}

#[test]
fn the_screens_show_a_record_whose_key_comes_after_it() {
    let (ana, bina, remote) = (fresh(ANA), fresh(BINA), MemoryRemote::default());
    let made = ana.append(&[draft(1)]).unwrap();
    ana.push(&remote).unwrap();
    bina.pull(&remote, None).unwrap();
    let mut screens = Screens::new(Connection::open_in_memory().unwrap());
    bina.follow(&mut screens).unwrap();
    assert!(screens.shown().is_empty());
    bina.accept(&ana.keys(&made).unwrap()).unwrap();
    bina.follow(&mut screens).unwrap();
    assert_eq!(screens.shown(), open_rows(&bina));
    assert_eq!(screens.shown().len(), 1);
}

#[test]
fn what_was_made_from_a_record_goes_with_it() {
    let (ana, bina) = (fresh(ANA), fresh(BINA));
    let remote = MemoryRemote::default();
    let first = ana.append(&[draft(1)]).unwrap().remove(0);
    let second = ana.append(&[from(2, MADE_FROM, &first)]).unwrap().remove(0);
    let third = ana.append(&[from(3, MADE_FROM, &second)]).unwrap().remove(0);
    let other = ana.append(&[from(4, "about", &first)]).unwrap().remove(0);
    let hers = bina.append(&[from(5, MADE_FROM, &first)]).unwrap().remove(0);
    bina.push(&remote).unwrap();
    ana.pull(&remote, None).unwrap();
    let done = ana.redact(&ids(&first), 6).unwrap();
    assert_eq!(done.moved.iter().collect::<BTreeSet<_>>(), BTreeSet::from([&first, &second, &third]));
    assert_eq!(done.left, ids(&hers));
    assert_eq!(open_rows(&ana).into_keys().collect::<Vec<_>>(), ids(&other));
}

#[test]
fn a_commitment_shows_once_its_author_signed_it() {
    let ana = fresh(ANA);
    let close = Draft { concept: COMMITMENT.into(), entity: "close:x".into(), body: json!({ "kind": "close" }), ..draft(1) };
    let made = ana.commit(std::slice::from_ref(&close)).unwrap();
    let find = |l: &Log| l.scan(&Scan { concepts: Some(vec![COMMITMENT.into()]), ..Scan::default() }).unwrap().len();
    assert_eq!((made.len(), find(&ana)), (1, 1));
    assert!(ana.append(&[close]).is_err());
    let remote = MemoryRemote::default();
    ana.push(&remote).unwrap();
    // The commitment without its signature.
    let alone = MemoryRemote::default();
    for tile in remote.list().unwrap() {
        let bytes = remote.get(&tile).unwrap().unwrap();
        if Tile::read(&bytes).unwrap().records[0].concept == COMMITMENT {
            alone.put(&tile, &bytes).unwrap();
        }
    }
    let bina = fresh(BINA);
    let mut screens = Screens::new(Connection::open_in_memory().unwrap());
    for (from, seen) in [(&alone, 0), (&remote, 1)] {
        bina.pull(from, None).unwrap();
        bina.follow(&mut screens).unwrap();
        assert_eq!((find(&bina), screens.shown().len()), (seen, seen));
    }
}

fn permutations(n: usize) -> Vec<Vec<usize>> {
    if n == 0 {
        return vec![vec![]];
    }
    let shorter = permutations(n - 1);
    shorter.iter().flat_map(|p| (0..n).map(move |at| [&p[..at], &[n - 1], &p[at..]].concat())).collect()
}

/// Tiles one by one, so that a test can choose the order they arrive in.
fn each_tile(from: &[&Log]) -> Vec<MemoryRemote> {
    let mut out: BTreeMap<String, MemoryRemote> = BTreeMap::new();
    for l in from {
        let remote = MemoryRemote::default();
        l.push(&remote).unwrap();
        for tile in remote.list().unwrap() {
            let one = MemoryRemote::default();
            one.put(&tile, &remote.get(&tile).unwrap().unwrap()).unwrap();
            out.insert(tile, one);
        }
    }
    out.into_values().collect()
}

#[test]
fn the_heads_are_the_same_in_every_order_of_arrival() {
    let ana = fresh(ANA);
    let a = ana.append(&[draft(1)]).unwrap().remove(0);
    let b = ana.append(&[from(2, "supersedes", &a)]).unwrap().remove(0);
    let c = ana.append(&[from(3, "supersedes", &a)]).unwrap().remove(0);
    let d = ana.append(&[from(4, "supersedes", &b)]).unwrap().remove(0);
    let keys = ana.keys(&[a, b, c.clone(), d.clone()]).unwrap();
    let tiles = each_tile(&[&ana]);
    let orders = permutations(4);
    assert_eq!((tiles.len(), orders.len()), (4, 24));
    for order in orders {
        let l = fresh(BINA);
        for at in order {
            l.pull(&tiles[at], None).unwrap();
        }
        l.accept(&keys).unwrap();
        let heads = l.heads("reading@1", "sensor:sita").unwrap();
        assert_eq!(heads.rows.iter().map(|r| &r.record.id).collect::<Vec<_>>(), [&c, &d]);
        assert!(heads.doubted.is_empty());
    }
    // One whose key has not come says that it replaces a row, and nobody here can tell whether it may.
    let l = fresh(BINA);
    tiles.iter().for_each(|t| drop(l.pull(t, None).unwrap()));
    l.accept(&keys.into_iter().filter(|(id, _)| *id != d).collect()).unwrap();
    let heads = l.heads("reading@1", "sensor:sita").unwrap();
    assert_eq!((heads.rows.len(), heads.doubted.len()), (2, 1));
}

#[test]
fn moves_and_erasures_end_alike_in_every_order_of_arrival_and_the_screens_follow() {
    let (ana, bina) = (fresh(ANA), fresh(BINA));
    let id = ana.append(&[draft(1)]).unwrap().remove(0);
    let kept = ana.append(&[draft(2)]).unwrap().remove(0);
    let keys = ana.keys(&[id.clone(), kept.clone()]).unwrap();
    ana.move_to(&ids(&id), 3, Some(&name(BINA))).unwrap();
    let given = ana.handover(&ids(&id)).unwrap();
    let remote = MemoryRemote::default();
    ana.push(&remote).unwrap();
    bina.pull(&remote, None).unwrap();
    bina.accept(&given).unwrap();
    bina.redact(&ids(&id), 4).unwrap();
    let tiles = each_tile(&[&ana, &bina]);
    assert_eq!(tiles.len(), 4);
    for order in permutations(4) {
        let l = fresh(3);
        let mut screens = Screens::new(Connection::open_in_memory().unwrap());
        for at in order {
            l.pull(&tiles[at], None).unwrap();
            l.accept(&keys).unwrap();
            l.accept(&given).unwrap();
            l.follow(&mut screens).unwrap();
            assert_eq!(screens.shown(), open_rows(&l));
        }
        assert_eq!(open_rows(&l).into_keys().collect::<Vec<_>>(), ids(&kept));
        assert!(matches!(content(&l, &id), Content::Redacted(_)));
        assert!(l.keys(&ids(&id)).unwrap().is_empty());
    }
}

/// Fails every call after some number of them. Half of the time the call that fails did its work first, as when
/// the power goes before the answer comes.
#[derive(Clone)]
struct Fuse(Arc<AtomicUsize>, bool);
impl Fuse {
    fn run<T, E>(&self, work: impl FnOnce() -> Result<T, E>, failed: impl Fn() -> E) -> Result<T, E> {
        match self.0.load(Ordering::SeqCst) {
            0 => return Err(failed()),
            1 if self.1 => drop(work()),
            1 => {}
            left => {
                self.0.store(left - 1, Ordering::SeqCst);
                return work();
            }
        }
        self.0.store(0, Ordering::SeqCst);
        Err(failed())
    }
}
fn cut() -> EngineError {
    EngineError::Failed("the power went".into())
}
struct Fused<T>(T, Fuse);
impl Engine for Fused<Arc<MemoryEngine>> {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        if self.1 .0.load(Ordering::SeqCst) == 0 { Err(cut()) } else { self.0.read(keys) }
    }
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        if self.1 .0.load(Ordering::SeqCst) == 0 { Err(cut()) } else { self.0.range(prefix) }
    }
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        self.1.run(|| self.0.write(entries), cut)
    }
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The names that a record's own key may have in a vault: its id, and the one it is made under before there is a record.
fn names_of(author: [u8; 32], keys: &Keys) -> Vec<String> {
    keys.iter().flat_map(|(id, key)| [id.clone(), format!("key {} {}", hex(&author), hex(&key.hash()))]).collect()
}

impl Vault for Fused<Arc<MemoryVault>> {
    fn put(&self, keys: &Keys) -> Result<(), VaultError> {
        self.1.run(|| self.0.put(keys), || VaultError::Store(cut()))
    }
    fn get(&self, ids: &[String]) -> Result<Keys, VaultError> {
        self.0.get(ids)
    }
    fn destroy(&self, ids: &[String]) -> Result<(), VaultError> {
        self.1.run(|| self.0.destroy(ids), || VaultError::Store(cut()))
    }
    fn note(&self, name: &str) -> Result<Option<Vec<u8>>, VaultError> {
        self.0.note(name)
    }
    fn set_note(&self, name: &str, note: &[u8]) -> Result<(), VaultError> {
        self.1.run(|| self.0.set_note(name, note), || VaultError::Store(cut()))
    }
}
impl Projection for Fused<&mut Screens> {
    fn at(&self) -> Result<u64, String> {
        self.0.at()
    }
    fn apply(&mut self, number: u64, changes: &[Change]) -> Result<(), String> {
        let Fused(screens, fuse) = self;
        fuse.run(|| screens.apply(number, changes), || "the power went".into())
    }
}

#[test]
fn a_stop_between_any_two_steps_loses_nothing_that_was_saved_and_brings_nothing_back() {
    for did_its_work in [false, true] {
        for steps in 1.. {
            assert!(steps < 120, "the work never came to an end");
            let (engine, vault) = (Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()));
            let mut screens = Screens::new(Connection::open_in_memory().unwrap());
            let fuse = Fuse(Arc::new(AtomicUsize::new(steps)), did_its_work);
            let (mut saved, mut asked_to_erase, mut old) = (BTreeSet::new(), None, None);
            let mut work = || -> Result<(), LogError> {
                let parts = || Parts {
                    engine: Box::new(Fused(engine.clone(), fuse.clone())),
                    vault: Box::new(Fused(vault.clone(), fuse.clone())),
                    door: Box::new(Open),
                    signer: Some(Box::new(signer(ANA))),
                    interest: None,
                };
                let l = Log::open(parts())?;
                let made = l.append(&[draft(1), draft(2)])?;
                saved.extend(made.iter().cloned());
                // Closed and opened, it goes on from what it noted in the vault.
                drop(l);
                let l = Log::open(parts())?;
                l.follow(&mut Fused(&mut screens, fuse.clone()))?;
                old = Some(l.keys(&made[..1])?);
                asked_to_erase = Some(made[0].clone());
                l.redact(&made[..1], 3)?;
                l.settle()?;
                drop(l);
                let l = Log::open(parts())?;
                l.follow(&mut Fused(&mut screens, fuse.clone()))?;
                saved.extend(l.append(&[draft(4)])?);
                l.follow(&mut Fused(&mut screens, fuse.clone()))?;
                Ok(())
            };
            let done = work().is_ok();
            let l = log(engine, vault.clone(), ANA);
            l.follow(&mut screens).unwrap();
            let open = open_rows(&l);
            assert_eq!(screens.shown(), open, "after {steps} steps");
            for row in l.scan(&readings()).unwrap() {
                match &row.content {
                    Content::Open => {}
                    // It was erased, so its key is gone and does not come back.
                    Content::Redacted(_) => {
                        assert_eq!(Some(&row.record.id), asked_to_erase.as_ref());
                        let names = names_of(signer(ANA).author(), old.as_ref().unwrap());
                        assert_eq!(names[0], row.record.id);
                        assert!(vault.get(&names).unwrap().is_empty());
                        assert_eq!(l.accept(old.as_ref().unwrap()).unwrap().taken, 0);
                    }
                    other => panic!("after {steps} steps a record is {other:?}"),
                }
            }
            for id in &saved {
                assert!(open.contains_key(id) || Some(id) == asked_to_erase.as_ref(), "after {steps} steps {id} is lost");
            }
            // Made again from nothing, the screens show the same.
            let mut again = Screens::new(Connection::open_in_memory().unwrap());
            l.follow(&mut again).unwrap();
            assert_eq!(again.shown(), open);
            if done {
                assert_eq!((open.len(), saved.len()), (2, 3));
                break;
            }
        }
    }
}

/// A backup brings back a vault as it was before a redaction, or a log as it was before a record came. Either way what the
/// vault noted is not taken for more than it says.
#[test]
fn a_vault_or_a_log_that_is_put_back_is_settled_when_it_is_opened() {
    let (key, at) = (Key::from_bytes([7; 32]), tempfile::tempdir().unwrap());
    let path = |name: &str| at.path().join(name);
    let open = |log: &str, vault: &str| {
        let parts = Parts {
            engine: Box::new(SqlEngine::open(&path(log), &key).unwrap()),
            vault: Box::new(SqlVault::open(&path(vault), &key).unwrap()),
            door: Box::new(Open),
            signer: Some(Box::new(signer(ANA))),
            interest: None,
        };
        Log::open(parts).unwrap()
    };
    let copy = |from: &str, to: &str| assert!(std::fs::copy(path(from), path(to)).unwrap() > 0);
    let l = open("log", "vault");
    let made = l.append(&[draft(1), draft(2), draft(3)]).unwrap();
    l.redact(&made[..1], 4).unwrap();
    drop(l);
    copy("vault", "vault before");
    copy("log", "log before");
    let l = open("log", "vault");
    let names = names_of(signer(ANA).author(), &l.keys(&made[1..2]).unwrap());
    l.redact(&made[1..2], 5).unwrap();
    drop(l);
    let held = |vault: &str| SqlVault::open(&path(vault), &key).unwrap().get(&names).unwrap().len();
    assert_eq!((held("vault"), held("vault before")), (0, 1));
    // The old vault with the log as it is now.
    drop(open("log", "vault before"));
    assert_eq!(held("vault before"), 0);
    // The vault as it is now with the old log, where the second redaction is not known. What it took stays gone.
    let l = open("log before", "vault");
    assert_eq!(l.keys(&made).unwrap().into_keys().collect::<Vec<_>>(), made[2..]);
    l.redact(&made[2..], 6).unwrap();
    drop(l);
    // And with another log, whose points are not in the note.
    let l = open("another log", "vault");
    let other = l.append(&[draft(8)]).unwrap();
    assert_eq!(open_rows(&l).into_keys().collect::<Vec<_>>(), other);
    drop(l);
    assert!(open("log", "vault").keys(&made).unwrap().is_empty());
}

#[test]
fn a_projection_of_another_log_is_not_followed() {
    let mut screens = Screens::new(Connection::open_in_memory().unwrap());
    let ana = fresh(ANA);
    ana.append(&[draft(1)]).unwrap();
    assert_eq!(ana.follow(&mut screens), Ok(1));
    assert_eq!(fresh(BINA).follow(&mut screens), Err(LogError::Ahead));
}

#[test]
fn records_that_typescript_made_are_taken_and_opened() {
    let all: Value = serde_json::from_str(include_str!("../../../packages/penlog/vectors/signed.json")).unwrap();
    let bytes = |hex: &str| -> Vec<u8> { (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect() };
    let remote = MemoryRemote::default();
    remote.put(all["tile"]["id"].as_str().unwrap(), &bytes(all["tile"]["bytes"].as_str().unwrap())).unwrap();
    struct Any;
    impl Door for Any {
        fn may_write(&self, _: &Record) -> Verdict {
            Verdict::Yes
        }
        fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
            Ok(content)
        }
    }
    let l = log_with(MemoryEngine::default(), MemoryVault::default(), ANA, Any);
    assert_eq!(l.pull(&remote, None).unwrap().taken, 5);
    let mut keys = Keys::new();
    let mut wanted = BTreeMap::new();
    for v in all["good"].as_array().unwrap().iter().filter(|v| v["key"].is_string()) {
        let id = v["record"]["id"].as_str().unwrap().to_owned();
        keys.insert(id.clone(), Key::from_bytes(bytes(v["key"].as_str().unwrap()).try_into().unwrap()));
        wanted.insert(id, (v["opens"]["entity"].clone(), v["opens"]["body"].clone()));
    }
    l.accept(&keys).unwrap();
    let rows = l.scan(&Scan::default()).unwrap();
    assert!(rows.iter().all(|r| r.content == Content::Open));
    assert_eq!(rows.into_iter().map(|r| (r.record.id, (Value::from(r.record.entity), r.record.body))).collect::<BTreeMap<_, _>>(), wanted);
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 24, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn devices_that_share_in_any_order_come_to_show_the_same(steps in prop::collection::vec((0usize..3, 0u8..6, any::<prop::sample::Index>()), 1..30)) {
        // All three act for one person, and hand each other every key.
        let devices = [fresh(ANA), fresh(ANA), fresh(ANA)];
        let mut screens = [(); 3].map(|()| Screens::new(Connection::open_in_memory().unwrap()));
        let remote = MemoryRemote::default();
        let mut made: Vec<String> = Vec::new();
        let mut erased = BTreeSet::new();
        for (i, (who, what, pick)) in steps.into_iter().enumerate() {
            let l = &devices[who];
            match what {
                0 | 1 => made.extend(l.append(&[draft(i as i64), draft(-(i as i64))]).unwrap()),
                2 => drop(l.push(&remote).unwrap()),
                3 => prop_assert!(l.pull(&remote, None).unwrap().refused.is_empty()),
                4 => l.cut("reading@1").unwrap(),
                _ if made.is_empty() => {}
                _ => {
                    let id = pick.get(&made).clone();
                    match l.redact(&ids(&id), i as i64) {
                        Ok(_) => drop(erased.insert(id)),
                        Err(why) => prop_assert_eq!(why, LogError::NotHeld(id)),
                    }
                }
            }
            l.follow(&mut screens[who]).unwrap();
            prop_assert_eq!(screens[who].shown(), open_rows(l));
        }
        for _ in 0..2 {
            for l in &devices {
                l.push(&remote).unwrap();
                l.pull(&remote, None).unwrap();
            }
        }
        let keys: Keys = devices.iter().flat_map(|l| l.keys(&made).unwrap()).collect();
        let kept: BTreeSet<String> = made.iter().filter(|id| !erased.contains(*id)).cloned().collect();
        for (l, screens) in devices.iter().zip(&mut screens) {
            l.accept(&keys).unwrap();
            l.follow(screens).unwrap();
            prop_assert_eq!(open_rows(l).into_keys().collect::<BTreeSet<_>>(), kept.clone());
            prop_assert_eq!(screens.shown(), open_rows(l));
            prop_assert!(l.keys(&erased.iter().cloned().collect::<Vec<_>>()).unwrap().is_empty());
        }
    }
}

#[test]
fn a_pull_from_a_place_misses_nothing_whichever_side_is_restored_from_a_backup() {
    type Device = (Arc<MemoryEngine>, Arc<MemoryVault>);
    let copy = |(e, v): &Device| -> Device {
        let to = MemoryEngine::default();
        to.write(&e.range("").unwrap()).unwrap();
        (Arc::new(to), v.clone())
    };
    let held = |l: &Log| l.as_of(l.point().unwrap().as_deref()).unwrap().ids().unwrap();
    // A small generator, so that each seed is the same walk every time.
    let mut seed = 7u64;
    let mut next = |below: u64| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 33) % below
    };
    for walk in 0..12 {
        let mut devices: Vec<Device> = (0..3).map(|_| Device::default()).collect();
        let mut backups: Vec<Device> = devices.iter().map(copy).collect();
        let mut logs: Vec<Log> = devices.iter().map(|(e, v)| log(e.clone(), v.clone(), ANA)).collect();
        let mut places: BTreeMap<(usize, usize), Value> = BTreeMap::new();
        for step in 0..30i64 {
            let i = next(3) as usize;
            match next(12) {
                0..=3 => drop(logs[i].append(&[draft(step), draft(-step)]).unwrap()),
                4..=8 => {
                    let from = (i + 1 + next(2) as usize) % 3;
                    let there = held(&logs[from]);
                    let place = places.get(&(i, from)).map(|p| Place::from_json(p).unwrap());
                    let pulled = logs[i].pull(&logs[from].served(), place.as_ref()).unwrap();
                    assert!(pulled.refused.is_empty() && pulled.place.again.is_empty());
                    places.insert((i, from), pulled.place.to_json());
                    assert!(held(&logs[i]).is_superset(&there), "walk {walk}, step {step}");
                    assert!(logs[from].served().since(pulled.place.of.as_deref(), None).unwrap().names.is_empty());
                }
                9 => logs[i].cut("reading@1").unwrap(),
                10 => backups[i] = copy(&devices[i]),
                _ => {
                    devices[i] = copy(&backups[i]);
                    logs[i] = log(devices[i].0.clone(), devices[i].1.clone(), ANA);
                }
            }
        }
    }
}

#[test]
fn a_snapshot_reads_as_the_log_did_and_an_erasure_reaches_it() {
    let l = fresh(ANA);
    assert_eq!(l.snapshot("start"), Ok(None));
    let a = l.append(&[draft(1)]).unwrap().remove(0);
    let b = l.append(&[draft(2)]).unwrap().remove(0);
    let point = l.snapshot("week 1").unwrap();
    let c = l.append(&[from(3, "supersedes", &a)]).unwrap().remove(0);
    let past = l.as_of(point.as_deref()).unwrap();
    let shown = |past: &Past| -> BTreeSet<String> {
        past.heads("reading@1", "sensor:sita").unwrap().rows.into_iter().map(|r| r.record.id).collect()
    };
    for _ in 0..2 {
        assert_eq!(shown(&past), BTreeSet::from([a.clone(), b.clone()]));
        assert_eq!(past.ids().unwrap(), BTreeSet::from([a.clone(), b.clone()]));
        assert_eq!(past.scan(&Scan { ids: Some(vec![a.clone(), c.clone()]), ..Scan::default() }).unwrap().len(), 1);
        l.cut("reading@1").unwrap();
    }
    let now = l.heads("reading@1", "sensor:sita").unwrap();
    assert_eq!(now.rows.into_iter().map(|r| r.record.id).collect::<BTreeSet<_>>(), BTreeSet::from([b.clone(), c]));
    l.redact(&ids(&a), 4).unwrap();
    assert_eq!(shown(&past), BTreeSet::from([b]));
    assert_eq!(l.snapshots().unwrap(), BTreeMap::from([("start".into(), None), ("week 1".into(), point.clone())]));
    assert!(l.snapshot("start").is_err());
    let other = fresh(BINA);
    other.append(&[draft(1), draft(2)]).unwrap();
    for wrong in [point.as_deref(), Some("1"), Some("x.y"), Some("0.")] {
        assert!(matches!(other.as_of(wrong), Err(LogError::NoSuchPoint(_))));
    }
    assert!(other.as_of(None).unwrap().ids().unwrap().is_empty());
}

#[test]
fn what_somebody_changed_in_the_store_is_found_by_a_check_and_never_read_as_content() {
    let (engine, vault) = (Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()));
    let l = log(engine.clone(), vault.clone(), ANA);
    let made = l.append(&[draft(1), draft(2)]).unwrap();
    l.commit(&[Draft { concept: COMMITMENT.into(), ..draft(3) }]).unwrap();
    let good = l.verify().unwrap();
    assert_eq!((good.records, good.refused, good.point), (4, vec![], l.point().unwrap()));

    // The first of the two readings gets another time, and every name that depends on it is made to fit.
    let all = engine.range("").unwrap();
    let (name, bytes) = all.iter().find(|(k, v)| k.starts_with("t/") && Tile::read(v).unwrap().records.len() == 2).unwrap();
    let mut records = Tile::read(bytes).unwrap().records;
    let changed = records[0].id.clone();
    assert!(made.contains(&changed));
    records[0].stamp = 0;
    let forged = Tile::pack(records).unwrap();
    let old = name.strip_prefix("t/").unwrap();
    let elsewhere = MemoryEngine::default();
    let entries: Vec<_> = all
        .iter()
        .map(|(k, v)| {
            let v = if k == name { forged.bytes.clone() } else { String::from_utf8(v.clone()).map_or_else(|e| e.into_bytes(), |v| v.replace(old, &forged.id).into_bytes()) };
            (k.replace(old, &forged.id), v)
        })
        .collect();
    elsewhere.write(&entries).unwrap();

    let l = log(elsewhere, vault, ANA);
    let found = l.verify().unwrap();
    assert_eq!((found.records, found.refused), (4, vec![(changed.clone(), Refusal::IdIsNotTheHash)]));
    assert!(matches!(content(&l, &changed), Content::Invalid(_)));
    assert_eq!(open_rows(&l).len(), 1);
}

/// Signs, except the one it is told to get wrong.
struct Slips(MemorySigner, std::sync::atomic::AtomicI64);
impl Signer for Slips {
    fn author(&self) -> [u8; 32] {
        self.0.author()
    }
    fn sign(&self, message: &[u8]) -> Option<[u8; 64]> {
        let mut signature = self.0.sign(message)?;
        if self.1.fetch_sub(1, std::sync::atomic::Ordering::Relaxed) == 0 {
            signature[40] ^= 1;
        }
        Some(signature)
    }
}

#[test]
fn one_wrong_signature_among_many_is_found_and_named_and_nothing_is_kept_with_it() {
    let many: Vec<Draft> = (0..600).map(draft).collect();
    let signer = |wrong| Slips(MemorySigner::from_secret([ANA; 32]), std::sync::atomic::AtomicI64::new(wrong));
    let engine = Arc::new(MemoryEngine::default());
    let parts = Parts {
        engine: Box::new(engine.clone()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Open),
        signer: Some(Box::new(signer(431))),
        interest: None,
    };
    let refused = Log::open(parts).unwrap().append(&many);
    assert_eq!(refused, Err(LogError::Record(Error::Refused(Refusal::AuthorDidNotSign))));
    assert_eq!(engine.range("").unwrap(), vec![]);

    let engine = Arc::new(MemoryEngine::default());
    let vault = Arc::new(MemoryVault::default());
    let made = log(engine.clone(), vault.clone(), ANA).append(&many).unwrap();
    let before = engine.range("").unwrap();
    let parts = Parts {
        engine: Box::new(engine.clone()),
        vault: Box::new(vault),
        door: Box::new(Open),
        signer: Some(Box::new(signer(431))),
        interest: None,
    };
    let redacting = Log::open(parts).unwrap();
    assert_eq!(redacting.redact(&made, 9), Err(LogError::Record(Error::Refused(Refusal::AuthorDidNotSign))));
    assert_eq!(engine.range("").unwrap(), before);
    assert_eq!(open_rows(&redacting).len(), 600);

    let key = Key::random().unwrap();
    let mut records: Vec<Record> = many.iter().map(|d| seal(d, &signer(-1), &key).unwrap()).collect();
    let (good, bad) = (records[430].clone(), &mut records[431]);
    // Another record's signature, under the id that goes with it.
    bad.body["signature"] = good.body["signature"].clone();
    let bad = bad.id.clone();
    let tile = Tile::pack(records).unwrap();
    let remote = MemoryRemote::default();
    remote.put(&tile.id, &tile.bytes).unwrap();
    let pulled = fresh(BINA).pull(&remote, None).unwrap();
    assert_eq!(pulled.taken, 0);
    assert!(pulled.refused.len() == 1 && pulled.refused[0].1.contains(&bad), "{:?}", pulled.refused);
}

/// Counts what it is asked to read, which is each time that a record is opened.
struct Counts(Arc<AtomicUsize>);
impl Door for Counts {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Ok(content)
    }
}

#[test]
fn one_entity_is_read_without_opening_the_others_and_a_redacted_one_leaves_the_index() {
    let at = tempdir().unwrap();
    let (engine, vault) = (Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()));
    let opened = Arc::new(AtomicUsize::new(0));
    let open_at = |engine: Arc<MemoryEngine>| {
        let index = SqlIndex::on(Connection::open(at.path().join("index.db")).unwrap()).unwrap();
        let door = Box::new(Counts(opened.clone()));
        let parts = Parts { engine: Box::new(engine), vault: Box::new(vault.clone()), door, signer: Some(Box::new(signer(ANA))), interest: None };
        Log::open_with(parts, Box::new(index)).unwrap()
    };
    let about = |entity: &str| Scan { entities: Some(vec![entity.to_owned()]), ..Scan::default() };
    let l = open_at(engine.clone());
    let made = l.append(&(0..60).map(|n| Draft { entity: format!("sensor:{}", n / 3), ..draft(n) }).collect::<Vec<_>>()).unwrap();
    assert_eq!(l.scan(&about("sensor:7")).unwrap().len(), 3);
    assert_eq!(l.heads("reading@1", "sensor:7").unwrap().rows.len(), 3);
    drop(l);

    // Opened again, it does not start over.
    let l = open_at(engine.clone());
    opened.store(0, Ordering::Relaxed);
    assert_eq!(l.scan(&about("sensor:7")).unwrap().len(), 3);
    assert_eq!(opened.load(Ordering::Relaxed), 3);

    assert!(holds(&on_disk(at.path()), b"sensor:7"));
    l.redact(&made[21..24], 100).unwrap();
    assert!(!holds(&on_disk(at.path()), b"sensor:7") && holds(&on_disk(at.path()), b"sensor:8"));
    assert_eq!(l.scan(&about("sensor:7")).unwrap(), vec![]);
    drop(l);

    // One that was cut short before it forgot does so when the log is opened.
    let mut late = SqlIndex::on(Connection::open(at.path().join("index.db")).unwrap()).unwrap();
    late.learn(None, &[About { id: made[21].clone(), concept: "reading@1".into(), entities: vec!["sensor:7".into()], supersedes: vec![], came: 1 }], &[]).unwrap();
    drop(late);
    assert!(holds(&on_disk(at.path()), b"sensor:7"));
    let l = open_at(engine.clone());
    assert_eq!(l.scan(&about("sensor:7")).unwrap(), vec![]);
    assert!(!holds(&on_disk(at.path()), b"sensor:7"));
    drop(l);

    // Beside another log it is made again.
    let other = open_at(Arc::new(MemoryEngine::default()));
    assert_eq!(other.scan(&about("sensor:8")).unwrap(), vec![]);
    assert!(!holds(&on_disk(at.path()), b"sensor:8"));
    other.append(&[Draft { entity: "sensor:8".into(), ..draft(1) }]).unwrap();
    assert_eq!(other.scan(&about("sensor:8")).unwrap().len(), 1);
}

#[test]
fn an_entity_is_found_once_its_key_comes_and_once_a_later_app_can_read_it() {
    struct Knows(bool);
    impl Door for Knows {
        fn may_write(&self, _: &Record) -> Verdict {
            Verdict::Yes
        }
        fn content(&self, _: &str, mut content: Opened) -> Result<Opened, String> {
            if !self.0 {
                return Err("not known yet".into());
            }
            content.entity = content.entity.to_uppercase();
            Ok(content)
        }
    }
    let ana = fresh(ANA);
    let made = ana.append(&[Draft { entity: "door".into(), ..draft(1) }]).unwrap();
    let sent = MemoryRemote::default();
    ana.push(&sent).unwrap();

    let at = tempdir().unwrap();
    let (engine, vault) = (Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()));
    let bina = |knows| {
        let index = SqlIndex::on(Connection::open(at.path().join("index.db")).unwrap()).unwrap();
        let door = Box::new(Knows(knows));
        let parts = Parts { engine: Box::new(engine.clone()), vault: Box::new(vault.clone()), door, signer: None, interest: None };
        Log::open_with(parts, Box::new(index)).unwrap()
    };
    let about = Scan { entities: Some(vec!["DOOR".into()]), ..Scan::default() };
    let old = bina(false);
    old.pull(&sent, None).unwrap();
    assert_eq!(old.scan(&about).unwrap(), vec![]);
    old.accept(&ana.keys(&made).unwrap()).unwrap();
    assert_eq!(old.scan(&about).unwrap(), vec![]);
    drop(old);
    assert_eq!(bina(true).scan(&about).unwrap().len(), 1);

    let new = fresh(BINA);
    let about = Scan { entities: Some(vec!["door".into()]), ..Scan::default() };
    new.pull(&sent, None).unwrap();
    assert_eq!(new.scan(&about).unwrap(), vec![]);
    new.accept(&ana.keys(&made).unwrap()).unwrap();
    assert_eq!(new.scan(&about).unwrap().len(), 1);
}

/// Counts the times that a save waits for the vault, and keeps what it was given.
#[derive(Default)]
struct Waits(MemoryVault, AtomicUsize, std::sync::Mutex<Keys>);
impl Vault for Waits {
    fn put(&self, keys: &Keys) -> Result<(), VaultError> {
        self.1.fetch_add(1, Ordering::Relaxed);
        self.2.lock().unwrap().extend(keys.clone());
        self.0.put(keys)
    }
    fn get(&self, ids: &[String]) -> Result<Keys, VaultError> {
        self.0.get(ids)
    }
    fn destroy(&self, ids: &[String]) -> Result<(), VaultError> {
        self.0.destroy(ids)
    }
}

/// The names of keys are guessed from the first few, so the order in which both kinds lie must not matter.
#[test]
fn every_key_is_found_whether_its_record_was_written_here_or_came() {
    let (here, there) = (log(Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()), ANA), log(Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()), ANA));
    let remote = MemoryRemote::default();
    let mine = |l: &Log, from: i64, n: i64| l.append(&(from..from + n).map(draft).collect::<Vec<_>>()).unwrap();
    let theirs = mine(&here, 0, 450);
    here.push(&remote).unwrap();
    there.pull(&remote, None).unwrap();
    there.accept(&here.keys(&theirs).unwrap()).unwrap();
    let own = mine(&there, 1000, 450);
    for ids in [[theirs.clone(), own.clone()].concat(), [own, theirs].concat()] {
        assert_eq!(there.keys(&ids).unwrap().into_keys().collect::<BTreeSet<_>>(), ids.iter().cloned().collect());
    }
    assert_eq!(there.scan(&Scan::default()).unwrap().iter().filter(|r| r.content == Content::Open).count(), 900);
}

#[test]
fn most_saves_do_not_wait_for_the_vault_and_no_key_is_used_twice() {
    let (engine, vault) = (Arc::new(MemoryEngine::default()), Arc::new(Waits::default()));
    let waits = || vault.1.swap(0, Ordering::Relaxed);
    let spare = |ids: &[String]| vault.2.lock().unwrap().len() - ids.len();
    let (mut ids, mut left) = (Vec::new(), 0);
    for opened in 0..3 {
        let l = log(engine.clone(), vault.clone(), ANA);
        ids.extend(l.append(&[draft(1000 * opened)]).unwrap());
        // Nothing is made ahead for whoever saves once.
        assert_eq!((waits(), spare(&ids)), (1, left));
        // Never more than were used.
        for n in 1..200 {
            ids.extend(l.append(&[draft(1000 * opened + n)]).unwrap());
            assert!(vault.2.lock().unwrap().len() <= 2 * ids.len());
        }
        assert!(waits() < 12);
        // Those left behind now are never used.
        left = spare(&ids);
        assert!(left > 0);
    }
    let l = log(engine, vault, ANA);
    let keys = l.keys(&ids).unwrap();
    let different: BTreeSet<[u8; 32]> = keys.values().map(Key::hash).collect();
    assert_eq!((keys.len(), different.len()), (ids.len(), ids.len()));
}

#[test]
fn a_reader_who_seals_with_my_key_and_redacts_that_does_not_reach_mine() {
    let vault = Arc::new(MemoryVault::default());
    let ana = log(MemoryEngine::default(), vault.clone(), ANA);
    let made = ana.append(&[draft(1)]).unwrap();
    let keys = ana.keys(&made).unwrap();
    assert_eq!(vault.get(&names_of(signer(ANA).author(), &keys)).unwrap().len(), 1);

    // Bina was given the key.
    let theirs = seal(&draft(2), &signer(BINA), &keys[&made[0]]).unwrap();
    let remote = MemoryRemote::default();
    let tile = Tile::pack(vec![theirs.clone()]).unwrap();
    remote.put(&tile.id, &tile.bytes).unwrap();
    let bina = fresh(BINA);
    bina.pull(&remote, None).unwrap();
    bina.redact(&ids(&theirs.id), 3).unwrap();
    bina.push(&remote).unwrap();

    assert_eq!(ana.pull(&remote, None).unwrap().refused, vec![]);
    assert!(matches!(ana.scan(&Scan { ids: Some(ids(&theirs.id).to_vec()), ..Scan::default() }).unwrap()[0].content, Content::Redacted(_)));
    assert!(open_rows(&ana).contains_key(&made[0]));

    // Handed on, it goes under both of its names.
    ana.move_to(&made, 4, Some(&hex(&signer(BINA).author()))).unwrap();
    assert_eq!(ana.handover(&made).unwrap().len(), 1);
    assert!(vault.get(&names_of(signer(ANA).author(), &keys)).unwrap().is_empty());
}

#[cfg(feature = "sqlcipher")]
#[test]
fn a_log_in_a_folder_is_encrypted_and_found_again_with_its_own_key_only() {
    let at = tempdir().unwrap();
    let folder = at.path().join("a").join("log");
    let open = |key: u8| Log::in_folder(&folder, &Key::from_bytes([key; 32]), Box::new(Open), Some(Box::new(signer(ANA))));
    let l = open(5).unwrap();
    let made = l.append(&[Draft { entity: "sensor:secret".into(), ..draft(1) }]).unwrap();
    let about = Scan { entities: Some(vec!["sensor:secret".into()]), ..Scan::default() };
    assert_eq!(l.scan(&about).unwrap().len(), 1);
    for secret in [&b"sensor:secret"[..], b"reading@1", made[0].as_bytes()] {
        assert!(!holds(&on_disk(&folder), secret));
    }
    // Its files are read as SQLite gives them, so that what is deleted has to be gone from the pages too.
    let plain = tempdir().unwrap();
    let file = |name: &str| Connection::open(plain.path().join(name)).unwrap();
    let vault = SqlVault::on(file("vault.db")).unwrap();
    let index = vault.index().unwrap();
    let parts =
        Parts { engine: Box::new(MemoryEngine::default()), vault: Box::new(vault), door: Box::new(Open), signer: Some(Box::new(signer(ANA))), interest: None };
    let beside = Log::open_with(parts, Box::new(index)).unwrap();
    let seen = beside.append(&[Draft { entity: "sensor:secret".into(), ..draft(1) }]).unwrap();
    assert_eq!(beside.scan(&about).unwrap().len(), 1);
    let key = *beside.keys(&seen).unwrap()[&seen[0]].as_bytes();
    // The index has it in memory until it is told to keep it.
    assert!(!beside.warm().unwrap());
    assert!(holds(&on_disk(plain.path()), b"sensor:secret") && holds(&on_disk(plain.path()), &key));
    beside.redact(&seen, 2).unwrap();
    assert!(!holds(&on_disk(plain.path()), b"sensor:secret") && !holds(&on_disk(plain.path()), &key));

    drop(l);
    assert_eq!(open(6).err(), Some(LogError::Engine(EngineError::Unreadable)));
    assert_eq!(open(5).unwrap().scan(&about).unwrap().len(), 1);
}

/// An index whose disk is gone.
struct NoIndex;
impl Index for NoIndex {
    fn point(&self) -> Result<Option<String>, String> {
        Ok(None)
    }
    fn learn(&mut self, _: Option<&str>, _: &[About], _: &[Arrival]) -> Result<(), String> {
        Err("no disk".into())
    }
    fn find(&self, _: Option<&str>, _: &str, _: Option<u64>) -> Result<Vec<String>, String> {
        Err("no disk".into())
    }
    fn heads(&self, _: &str, _: &str, _: Option<u64>) -> Result<Vec<String>, String> {
        Err("no disk".into())
    }
    fn replaced(&self, _: &str, _: &str, _: &[String], _: Option<u64>) -> Result<Vec<String>, String> {
        Err("no disk".into())
    }
    fn came(&self, _: &[String]) -> Result<Vec<Option<u64>>, String> {
        Err("no disk".into())
    }
    fn clear(&mut self) -> Result<(), String> {
        Err("no disk".into())
    }
}

#[test]
fn an_index_that_fails_keeps_no_key_alive() {
    let vault = Arc::new(MemoryVault::default());
    let parts = Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(vault.clone()),
        door: Box::new(Open),
        signer: Some(Box::new(signer(ANA))),
        interest: None,
    };
    let l = Log::open_with(parts, Box::new(NoIndex)).unwrap();
    let made = l.append(&[draft(1)]).unwrap();
    let key = l.keys(&made).unwrap().remove(&made[0]).unwrap();
    let kept = [format!("key {} {}", hex(&signer(ANA).author()), hex(&key.hash()))];
    assert_eq!(vault.get(&kept).unwrap().len(), 1);
    assert_eq!(l.redact(&made, 2), Err(LogError::Index("no disk".into())));
    assert!(vault.get(&kept).unwrap().is_empty());
}

/// Lets each record in once the grant before it is held: every fourth is one.
struct Granted(Arc<std::sync::Mutex<BTreeSet<i64>>>);
impl Door for Granted {
    fn may_write(&self, r: &Record) -> Verdict {
        if r.stamp % 4 == 0 || self.0.lock().unwrap().contains(&(r.stamp / 4)) { Verdict::Yes } else { Verdict::NotYet }
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

#[test]
fn one_pull_takes_what_waits_for_something_older_and_asks_once_for_what_waits_in_vain() {
    let ana = log(Arc::new(MemoryEngine::default()), Arc::new(MemoryVault::default()), ANA);
    let mail = MemoryRemote::default();
    for n in 0..12 {
        ana.append(&[Draft { body: json!({ "n": n, "place": "x".repeat(400_000) }), ..draft(n) }]).unwrap();
        ana.push(&mail).unwrap();
    }
    let with = |held: Arc<std::sync::Mutex<BTreeSet<i64>>>| {
        let parts = Parts {
            engine: Box::new(MemoryEngine::default()),
            vault: Box::new(MemoryVault::default()),
            door: Box::new(Granted(held)),
            signer: None,
            interest: None,
        };
        Log::open(parts).unwrap()
    };
    let held = Arc::new(std::sync::Mutex::new(BTreeSet::new()));
    let l = with(held.clone());
    let pulled = l.pull_and_tell(&mail, None, &mut |_| {
        let stamps = l.scan(&Scan::default()).unwrap().into_iter().map(|r| r.record.stamp);
        held.lock().unwrap().extend(stamps.filter(|n| n % 4 == 0).map(|n| n / 4));
    });
    let pulled = pulled.unwrap();
    assert_eq!((pulled.taken, pulled.waiting, pulled.place.again), (12, vec![], vec![]));

    // Nobody notes the grants here, so nine wait on. Each is asked for once, and once more after the grants came.
    let mut told = Vec::new();
    let pulled = with(Arc::default()).pull_and_tell(&mail, None, &mut |now| told.push(now.done)).unwrap();
    assert_eq!((pulled.taken, pulled.waiting.len()), (3, 9));
    assert_eq!(pulled.place.again, pulled.waiting);
    assert!(told.is_sorted() && told.last() == Some(&12));
}
