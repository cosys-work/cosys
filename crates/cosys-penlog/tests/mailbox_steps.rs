//! What a mailbox sees of a log is the same in both languages. `vectors/mailbox-steps.json` holds random runs of three
//! devices, and after each step everything that can be seen from outside: what was put and taken out, in order; which names were
//! read; what the sync said; what each device can read then. This crate and `@cosys/penlog` go through the same runs, and each has to
//! say the same after every step. A log does one thing at each step, so that makes the two bisimilar on these runs.
//!
//! To write the file again, or other runs to another place: `PENLOG_STEPS=<seed>,<runs>,<file> cargo test --test mailbox_steps`.

use std::cell::{Cell, RefCell};
use std::collections::BTreeSet;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use cosys_penlog::*;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

struct Open;
impl Door for Open {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn hash(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes)[..8])
}
fn signer() -> MemorySigner {
    MemorySigner::from_secret([1; 32])
}

/// A keeper that writes down what is done to it, and lets so many changes through before the network goes. What is read is no
/// step of its own: a device may read in any order, and ahead.
#[derive(Default)]
struct Watched {
    held: RefCell<MemoryKeeper>,
    left: Cell<i64>,
    did: RefCell<Vec<String>>,
    read: RefCell<BTreeSet<String>>,
}
impl Watched {
    fn change(&self, what: String) -> Result<(), String> {
        if self.left.get() == 0 {
            return Err("no network".into());
        }
        self.left.set(self.left.get() - 1);
        self.did.borrow_mut().push(what);
        Ok(())
    }
    fn all(&self) -> Vec<(String, Vec<u8>)> {
        let held = self.held.borrow();
        held.list().unwrap().into_iter().map(|name| (name.clone(), held.get(&name).unwrap().unwrap())).collect()
    }
}
impl Keeper for Watched {
    fn list(&self) -> Result<Vec<String>, String> {
        self.read.borrow_mut().insert("all names".into());
        self.held.borrow().list()
    }
    fn since(&self, after: Option<&str>) -> Result<Tail, String> {
        self.held.borrow().since(after)
    }
    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.read.borrow_mut().insert(name[..18].into());
        self.held.borrow().get(name)
    }
    fn has(&self, name: &str) -> Result<bool, String> {
        self.held.borrow().has(name)
    }
    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        self.change(format!("put {} {}", &name[..18], hash(bytes)))?;
        self.held.borrow().put(name, bytes)
    }
    fn remove(&self, name: &str) -> Result<(), String> {
        self.change(format!("remove {}", &name[..18]))?;
        self.held.borrow().remove(name)
    }
}

struct Device {
    log: Log,
    reached: Option<Reached>,
}
impl Device {
    fn new() -> Device {
        let parts = Parts {
            engine: Box::new(MemoryEngine::default()),
            vault: Box::new(MemoryVault::default()),
            door: Box::new(Open),
            signer: Some(Box::new(signer())),
            interest: None,
        };
        Device { log: Log::open(parts).unwrap(), reached: None }
    }
    fn readable(&self) -> Vec<String> {
        let rows = self.log.scan(&Scan { concepts: Some(vec!["note@1".into()]), ..Scan::default() }).unwrap();
        let open: BTreeSet<String> = rows.into_iter().filter(|r| r.content == Content::Open).map(|r| r.record.id).collect();
        open.into_iter().collect()
    }
}

/// What a step asks of a device, by its number in the file.
fn step(devices: &mut [Device], keeper: &Watched, copies: &mut Vec<Vec<(String, Vec<u8>)>>, step: &Value) -> Value {
    let device = &mut devices[step["who"].as_u64().unwrap() as usize];
    let pick = step["some"].as_u64().unwrap() as usize;
    let stamp = step["stamp"].as_i64().unwrap();
    let one = |device: &Device| device.readable().get(pick % device.readable().len().max(1)).cloned();
    match step["what"].as_str().unwrap() {
        "save" => {
            let tile = STANDARD.decode(step["tile"].as_str().unwrap()).unwrap();
            let id = Tile::read(&tile).unwrap().records[0].id.clone();
            let from = MemoryRemote::default();
            from.put(&Tile::read(&tile).unwrap().id, &tile).unwrap();
            device.log.pull(&from, None).unwrap();
            let key: [u8; 32] = STANDARD.decode(step["key"].as_str().unwrap()).unwrap().try_into().unwrap();
            device.log.accept(&Keys::from([(id, Key::from_bytes(key))])).unwrap();
        }
        "redact" => drop(one(device).map(|id| device.log.redact(&[id], stamp).unwrap())),
        "move" => drop(one(device).map(|id| device.log.move_to(&[id], stamp, Some(&hex(&signer().author()))).unwrap())),
        "cut" => device.log.cut("note@1").unwrap(),
        "forget" => device.reached = None,
        // What none of these devices wrote.
        "junk" => {
            let name = hash(&[pick as u8]).repeat(4);
            keeper.held.borrow().put(&name, b"junk").unwrap();
            keeper.held.borrow().put(&format!("k-{name}"), b"junk").unwrap();
        }
        "copy" => copies.push(keeper.all()),
        "put back" => {
            let new = MemoryKeeper::default();
            if let Some(copy) = copies.get(pick % copies.len().max(1)) {
                copy.iter().for_each(|(name, bytes)| new.put(name, bytes).unwrap());
            }
            *keeper.held.borrow_mut() = new;
        }
        _ => {
            keeper.left.set(step["stops"].as_i64().unwrap_or(i64::MAX));
            let done = device.log.sync(&Mailbox::new(keeper, &Key::from_bytes([5; 32])), device.reached.as_ref());
            let said = match done {
                Err(_) => json!("stopped"),
                Ok(done) => {
                    let mut known = done.reached.known.clone();
                    known.sort();
                    let short = |names: &[String]| names.iter().map(|name| name[..18].to_owned()).collect::<Vec<_>>();
                    let said = json!({
                        "taken": done.pulled.taken, "refused": done.pulled.refused.len(), "keys": done.keys, "sent": done.sent,
                        "again": short(&done.reached.sheets), "known": hash(known.join(" ").as_bytes()),
                        "moves": done.reached.moves, "sinceWhole": done.reached.since_whole,
                    });
                    device.reached = Some(done.reached);
                    said
                }
            };
            let all: String = keeper.all().iter().map(|(name, bytes)| format!("{name} {}\n", hash(bytes))).collect();
            return json!({
                "did": keeper.did.take(), "read": keeper.read.take(), "said": said, "holds": hash(all.as_bytes()),
                "reads": hash(device.readable().join(" ").as_bytes()),
            });
        }
    }
    Value::Null
}

fn play(steps: &[Value]) -> Vec<Value> {
    let mut devices = [Device::new(), Device::new(), Device::new()];
    let (keeper, mut copies) = (Watched::default(), Vec::new());
    steps.iter().map(|x| step(&mut devices, &keeper, &mut copies, x)).collect()
}

fn made(seed: u64, runs: usize) -> Value {
    let mut state = seed;
    let mut below = |n: u64| {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (state >> 33) % n
    };
    let runs = (0..runs).map(|_| {
        let mut steps: Vec<Value> = (0..26)
            .map(|n| {
                let (who, some) = (below(3), below(40));
                let mut step = json!({ "who": who, "some": some, "stamp": n, "what": match below(20) {
                    0..=4 => "save", 5..=6 => "redact", 7 => "move", 8 => "cut", 9 => "forget", 10 => "copy", 11 => "put back", 12 => "junk", _ => "sync",
                } });
                if step["what"] == "save" {
                    let key: [u8; 32] = std::array::from_fn(|_| below(256) as u8);
                    let draft = Draft { concept: "note@1".into(), stamp: n, entity: "thing:1".into(), refs: vec![], body: json!({ "n": n }) };
                    let tile = Tile::pack(vec![seal(&draft, &signer(), &Key::from_bytes(key)).unwrap()]).unwrap();
                    step["tile"] = STANDARD.encode(&tile.bytes).into();
                    step["key"] = STANDARD.encode(key).into();
                }
                if step["what"] == "sync" && below(3) == 0 {
                    step["stops"] = below(7).into();
                }
                step
            })
            .collect();
        // To the end, twice, so that all are level.
        steps.extend((0..6).map(|n| json!({ "who": n % 3, "some": 0, "stamp": 0, "what": "sync" })));
        for (step, seen) in steps.clone().iter().zip(play(&steps)).enumerate().filter(|(_, (_, seen))| !seen.is_null()).map(|(at, (_, seen))| (at, seen)) {
            steps[step]["seen"] = seen;
        }
        steps
    });
    runs.collect::<Vec<_>>().into()
}

#[test]
fn a_mailbox_sees_the_same_of_both_languages() {
    if let Ok(asked) = std::env::var("PENLOG_STEPS") {
        let asked: Vec<&str> = asked.splitn(3, ',').collect();
        let runs = made(asked[0].parse().unwrap(), asked[1].parse().unwrap());
        let lines: Vec<String> = runs.as_array().unwrap().iter().map(Value::to_string).collect();
        std::fs::write(asked[2], format!("[\n{}\n]\n", lines.join(",\n"))).unwrap();
        return;
    }
    let runs: Vec<Vec<Value>> = serde_json::from_str(include_str!("../../../packages/penlog/vectors/mailbox-steps.json")).unwrap();
    assert!(runs.len() >= 20);
    for (run, steps) in runs.iter().enumerate() {
        for (at, seen) in play(steps).into_iter().enumerate() {
            assert_eq!(seen, steps[at].get("seen").cloned().unwrap_or_default(), "run {run}, step {at}: {}", steps[at]["what"]);
        }
    }
}
