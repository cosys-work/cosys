//! Two programs with one log open. `programs.test.ts` does the same in orders that a seed gives.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use cosys_penlog::*;
use serde_json::{json, Value};

type Act = Box<dyn FnOnce() + Send>;

/// Runs something else before a step of this program, and lets none of its steps through from another on, as when it is killed.
struct Steps {
    done: AtomicUsize,
    at: usize,
    other: Mutex<Option<Act>>,
    stop: usize,
}
impl Steps {
    fn new(at: usize, stop: usize, other: Act) -> Arc<Steps> {
        Arc::new(Steps { done: AtomicUsize::new(0), at, other: Mutex::new(Some(other)), stop })
    }
    fn step(&self) -> Result<(), EngineError> {
        let n = self.done.fetch_add(1, Ordering::SeqCst);
        if n == self.at {
            if let Some(other) = self.other.lock().unwrap().take() {
                other();
            }
        }
        if n >= self.stop { Err(EngineError::Failed("stopped".into())) } else { Ok(()) }
    }
}
struct Stepped<T>(T, Arc<Mutex<Option<Arc<Steps>>>>);
impl<T> Stepped<T> {
    fn step(&self) -> Result<(), EngineError> {
        let steps = self.1.lock().unwrap().clone();
        steps.map_or(Ok(()), |steps| steps.step())
    }
}
impl<E: Engine> Engine for Stepped<E> {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        self.step()?;
        self.0.read(keys)
    }
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        self.step()?;
        self.0.range(prefix)
    }
    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        self.step()?;
        self.0.write(entries)
    }
}
impl<V: Vault> Vault for Stepped<V> {
    fn put(&self, keys: &Keys) -> Result<(), VaultError> {
        self.step().map_err(VaultError::Store)?;
        self.0.put(keys)
    }
    fn get(&self, ids: &[String]) -> Result<Keys, VaultError> {
        self.step().map_err(VaultError::Store)?;
        self.0.get(ids)
    }
    fn destroy(&self, ids: &[String]) -> Result<(), VaultError> {
        self.step().map_err(VaultError::Store)?;
        self.0.destroy(ids)
    }
    fn note(&self, name: &str) -> Result<Option<Vec<u8>>, VaultError> {
        self.step().map_err(VaultError::Store)?;
        self.0.note(name)
    }
    fn set_note(&self, name: &str, note: &[u8]) -> Result<(), VaultError> {
        self.step().map_err(VaultError::Store)?;
        self.0.set_note(name, note)
    }
}

/// What two programs share.
#[derive(Clone, Default)]
struct Shared(Arc<MemoryEngine>, Arc<MemoryVault>);
impl Shared {
    fn open(&self, signer: u8) -> Log {
        self.stepped(signer, Arc::default())
    }
    fn stepped(&self, signer: u8, steps: Arc<Mutex<Option<Arc<Steps>>>>) -> Log {
        Log::open(Parts {
            engine: Box::new(Stepped(self.0.clone(), steps.clone())),
            vault: Box::new(Stepped(self.1.clone(), steps)),
            ..parts(signer)
        })
        .unwrap()
    }
}
fn parts(signer: u8) -> Parts {
    Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Kinds::new([RecordKind::of::<Value>("note@1").unwrap()], |_| Verdict::Yes).unwrap()),
        signer: Some(Box::new(MemorySigner::from_secret([signer; 32]))),
        interest: None,
    }
}
fn author(n: u8) -> String {
    MemorySigner::from_secret([n; 32]).author().iter().map(|b| format!("{b:02x}")).collect()
}
fn one(log: &Log, entity: &str, n: i64) -> String {
    let refs = vec![];
    log.append(&[Draft { concept: "note@1".into(), stamp: n, entity: entity.into(), refs, body: json!({ "n": n }) }]).unwrap().remove(0)
}
fn is_open(log: &Log, id: &str) -> bool {
    let rows = log.scan(&Scan { ids: Some(vec![id.into()]), ..Scan::default() }).unwrap();
    rows.iter().any(|row| row.content == Content::Open)
}
/// A record of 2's that this store holds without its key, and the key.
fn without(shared: &Shared) -> (String, Keys) {
    let there = Log::open(parts(2)).unwrap();
    let id = one(&there, "a", 7);
    shared.open(1).pull(&there.served(), None).unwrap();
    (id.clone(), there.keys(&[id]).unwrap())
}
/// Every key that the record may be held under, by any of the names that a move gave it.
fn held(shared: &Shared, id: &str) -> usize {
    let log = shared.open(1);
    let about = Scan { targets: Some(vec![id.into()]), ..Scan::default() };
    let moves: Vec<String> = log.scan(&about).unwrap().into_iter().map(|row| row.record.id).collect();
    let names = moves.iter().map(|m| format!("to {m}")).chain(moves.iter().cloned()).chain([id.to_owned()]).collect::<Vec<_>>();
    shared.1.get(&names).unwrap().len()
}

/// The records that are shown, kept as an app's own table keeps them.
#[derive(Default, Clone)]
struct Table(u64, BTreeMap<String, Value>);
impl Projection for Table {
    fn at(&self) -> Result<u64, String> {
        Ok(self.0)
    }
    fn apply(&mut self, number: u64, changes: &[Change]) -> Result<(), String> {
        for change in changes {
            match change {
                Change::Show(r) => drop(self.1.insert(r.id.clone(), r.body.clone())),
                Change::Hide(id) => drop(self.1.remove(id)),
            }
        }
        self.0 = number;
        Ok(())
    }
}

#[test]
fn a_read_shows_nothing_that_the_other_closed_and_all_it_got_a_key_for() {
    let shared = Shared::default();
    let (here, there) = (shared.open(1), shared.open(1));
    let (a, b) = (one(&here, "a", 1), one(&here, "b", 2));
    assert!(is_open(&there, &a) && is_open(&there, &b));
    assert_eq!(there.heads("note@1", "a").unwrap().rows.len(), 1);
    let point = there.point().unwrap();
    here.redact(&[a.clone()], 5).unwrap();
    assert_eq!(there.heads("note@1", "a").unwrap().rows.len(), 0);
    here.move_to(&[b.clone()], 6, Some(&author(2))).unwrap();
    assert!(!is_open(&there, &b) && !is_open(&there, &a));
    let ids = Scan { ids: Some(vec![a.clone(), b.clone()]), ..Scan::default() };
    assert!(there.as_of(point.as_deref()).unwrap().scan(&ids).unwrap().iter().all(|row| row.content != Content::Open));
    assert_eq!(there.keys(&[a.clone(), b.clone()]).unwrap().len(), 0);
    assert_eq!(there.handover(&[b]).unwrap().len(), 1);
    assert_eq!(there.erasure(&[a.clone()]).unwrap().erased, [a]);

    let (late, keys) = without(&shared);
    assert!(!is_open(&there, &late));
    assert_eq!(here.accept(&keys).unwrap().taken, 1);
    assert!(is_open(&there, &late));
    assert_eq!(there.heads("note@1", "a").unwrap().rows.len(), 1);
}

#[test]
fn a_sum_has_once_what_the_other_wrote_while_it_was_read() {
    for (at, plain, known) in (0..24).flat_map(|at| [(at, false, false), (at, false, true), (at, true, false), (at, true, true)]) {
        let shared = Shared::default();
        let sums = |steps| {
            let (kind, signer) = (RecordKind::of::<Value>("note@1").unwrap(), MemorySigner::from_secret([1; 32]));
            let kind = kind.archetype(Shape::product([("n", Shape::Monoidal)]).unwrap());
            let door = Kinds::new([if plain { kind.plain() } else { kind }], |_| Verdict::Yes).unwrap();
            let (engine, vault) = (Stepped(shared.0.clone(), Arc::clone(&steps)), Stepped(shared.1.clone(), steps));
            Log::open(Parts { engine: Box::new(engine), vault: Box::new(vault), door: Box::new(door), signer: Some(Box::new(signer)), interest: None }).unwrap()
        };
        let steps: Arc<Mutex<Option<Arc<Steps>>>> = Arc::default();
        let (here, there) = (sums(steps.clone()), sums(Arc::default()));
        let sum = || here.value("note@1", "a").unwrap().value.unwrap()["n"].as_i64().unwrap();
        one(&here, "a", 1);
        if known {
            assert_eq!(sum(), 1);
        }
        one(&there, "a", 10);
        *steps.lock().unwrap() = Some(Steps::new(at, usize::MAX, Box::new(move || drop(one(&there, "a", 100)))));
        sum();
        let other = steps.lock().unwrap().take();
        let wrote = other.unwrap().other.lock().unwrap().is_none();
        assert_eq!(sum(), if wrote { 111 } else { 11 }, "at {at}, plain {plain}, known {known}");
    }
}

/// Each step of one program with all of the other's before it, and the first one stopped at that step, a later one or none.
fn everywhere(mut run: impl FnMut(usize, usize)) {
    for at in 0..36 {
        for stop in (at..at + 12).chain([usize::MAX]) {
            run(at, stop);
        }
    }
}

#[test]
fn a_redaction_while_the_other_puts_its_key_away_leaves_no_key() {
    let mut late = 0;
    everywhere(|at, stop| {
        let shared = Shared::default();
        let (id, keys) = without(&shared);
        let steps: Arc<Mutex<Option<Arc<Steps>>>> = Arc::default();
        let takes = shared.stepped(1, steps.clone());
        let redacts = Arc::new(shared.open(2));
        let did = Arc::new(Mutex::new(false));
        let other = (redacts.clone(), did.clone(), id.clone());
        *steps.lock().unwrap() = Some(Steps::new(at, stop, Box::new(move || {
            other.0.redact(&[other.2.clone()], 9).unwrap();
            // It notes the state, so nobody goes over this again at the next start.
            other.0.settle().unwrap();
            *other.1.lock().unwrap() = true;
        })));
        let taken = takes.accept(&keys);
        let _ = is_ok_now(&takes);
        *steps.lock().unwrap() = None;
        if !*did.lock().unwrap() {
            return;
        }
        late += usize::from(taken.is_ok());
        if stop < usize::MAX {
            std::mem::forget(takes);
            drop(shared.open(1));
        }
        assert_eq!(held(&shared, &id), 0, "at {at}, stopped at {stop}");
        assert!(!is_open(&redacts, &id));
    });
    assert!(late > 0);
}
fn is_ok_now(log: &Log) -> bool {
    log.scan(&Scan::default()).is_ok()
}

#[test]
fn nor_when_the_other_keeps_it_for_a_new_owner() {
    everywhere(|at, stop| {
        let shared = Shared::default();
        let id = one(&shared.open(1), "a", 1);
        let steps: Arc<Mutex<Option<Arc<Steps>>>> = Arc::default();
        let moves = shared.stepped(1, steps.clone());
        let redacts = [shared.open(1), shared.open(2)];
        let did = Arc::new(Mutex::new(false));
        let other = (redacts, did.clone(), id.clone());
        *steps.lock().unwrap() = Some(Steps::new(at, stop, Box::new(move || {
            // The move may have come first, and then it is for the new owner to redact.
            *other.1.lock().unwrap() = other.0.iter().any(|log| log.redact(&[other.2.clone()], 9).is_ok());
            other.0.iter().for_each(|log| log.settle().unwrap());
        })));
        let _ = moves.move_to(&[id.clone()], 8, Some(&author(2)));
        *steps.lock().unwrap() = None;
        if stop < usize::MAX {
            std::mem::forget(moves);
            drop(shared.open(1));
        }
        assert!(*did.lock().unwrap() || held(&shared, &id) <= 1);
        if *did.lock().unwrap() {
            assert_eq!(held(&shared, &id), 0, "at {at}, stopped at {stop}");
        }
    });
}

#[test]
fn a_key_that_came_is_heard_of_by_whoever_follows_the_log() {
    let mut between = 0;
    everywhere(|at, stop| {
        let shared = Shared::default();
        let (id, keys) = without(&shared);
        let steps: Arc<Mutex<Option<Arc<Steps>>>> = Arc::default();
        let takes = shared.stepped(1, steps.clone());
        let reads = Arc::new(shared.open(1));
        let table = Arc::new(Mutex::new(Table::default()));
        let other = (reads.clone(), table.clone());
        *steps.lock().unwrap() = Some(Steps::new(at, stop, Box::new(move || {
            other.0.follow(&mut *other.1.lock().unwrap()).unwrap();
        })));
        let _ = takes.accept(&keys);
        *steps.lock().unwrap() = None;
        if stop < usize::MAX {
            std::mem::forget(takes);
            drop(shared.open(1));
        }
        let mut table = table.lock().unwrap();
        between += usize::from(table.0 > 1 && !table.1.contains_key(&id));
        reads.follow(&mut *table).unwrap();
        let has = shared.1.get(std::slice::from_ref(&id)).unwrap().len() == 1;
        assert_eq!(table.1.contains_key(&id), has, "at {at}, stopped at {stop}");
        assert_eq!(is_open(&reads, &id), has);
    });
    assert!(between > 0);
}

#[test]
fn what_a_stopped_program_left_is_said_at_two_starts_and_no_more() {
    let shared = Shared::default();
    let (id, keys) = without(&shared);
    let steps: Arc<Mutex<Option<Arc<Steps>>>> = Arc::default();
    let takes = shared.stepped(1, steps.clone());
    let last = || shared.0.range("n/").unwrap().len();
    let before = last();
    // Stopped once it said that the key is coming.
    for stop in 0.. {
        *steps.lock().unwrap() = Some(Steps::new(usize::MAX, stop, Box::new(|| ())));
        assert!(takes.accept(&keys).is_err());
        if last() > before {
            break;
        }
    }
    std::mem::forget(takes);
    let said: Vec<usize> = (0..4).map(|_| { drop(shared.open(1)); last() - before }).collect();
    assert_eq!(said, [3, 5, 5, 5]);
    assert!(!is_open(&shared.open(1), &id));
}

#[cfg(feature = "sqlcipher")]
#[test]
fn two_on_one_folder_agree_and_its_index_keeps_no_name_of_what_was_redacted() {
    let folder = tempfile::tempdir().unwrap();
    let key = Key::from_bytes([9; 32]);
    let open = || {
        let Parts { door, signer, .. } = parts(1);
        Log::in_folder(folder.path(), &key, door, signer).unwrap()
    };
    let (here, there) = (open(), open());
    let ids: Vec<String> = (0..40).map(|n| one(if n % 2 == 0 { &here } else { &there }, &format!("e{}", n % 4), n)).collect();
    for log in [&here, &there] {
        assert_eq!(log.heads("note@1", "e1").unwrap().rows.len(), 10);
    }
    // One of them has the name of the entity in memory still, and moves it to the kept index after it was redacted.
    here.redact(&ids.iter().skip(1).step_by(4).cloned().collect::<Vec<_>>(), 50).unwrap();
    while there.warm().unwrap() {}
    assert_eq!(there.heads("note@1", "e1").unwrap().rows.len(), 0);
    drop((here, there));
    let log = open();
    assert_eq!(log.heads("note@1", "e1").unwrap().rows.len(), 0);
    assert_eq!(log.heads("note@1", "e2").unwrap().rows.len(), 10);
    assert_eq!(log.verify().unwrap().refused.len(), 0);
}
