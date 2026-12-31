//! The crate's side of the bisimulation with `@cosys/penlog` (`packages/penlog/vectors/bisim.ts`). Two devices, `a`
//! and `b`, each hold a log, and share one remote; a third owner, `c`, is a key that neither device holds. Each run of
//! `bisim.json` is taken here step by step, and after every step both devices must show what `@cosys/penlog`
//! showed, in the same normal form.
//!
//! Each side makes its own random keys, so the same record has a different id on each. A record is named by the
//! step that wrote it (`3.1` is the second record of step 3), and a key move by what it moves and the step it
//! follows (`move 3.1 under 3.1`).

use std::collections::BTreeMap;

use cosys_penlog::*;
use serde_json::{json, Value};

const CONCEPTS: [&str; 2] = ["note@1", "task@1"];

/// The app on both devices, as `bisim.ts` has it: notes, tasks and key moves, from anyone.
struct App;

impl Door for App {
    fn may_write(&self, record: &Record) -> Verdict {
        if CONCEPTS.contains(&record.concept.as_str()) || record.concept == KEY_MOVE {
            Verdict::Yes
        } else {
            Verdict::No("this log holds notes and tasks".into())
        }
    }
    /// A note holds its text, a task its title and whether it is done, and nothing else is read. A secret reads as a
    /// note does, so that the door is what refuses it.
    fn content(&self, concept: &str, content: Opened) -> Result<Opened, String> {
        let body = &content.body;
        match concept {
            "note@1" | "secret@1" if body["text"].is_string() => {
                Ok(Opened { body: json!({ "text": body["text"] }), ..content })
            }
            "task@1" if body["title"].is_string() && body["done"].is_boolean() => {
                Ok(Opened { body: json!({ "title": body["title"], "done": body["done"] }), ..content })
            }
            _ => Err(format!("not what a {concept} holds")),
        }
    }
}

const DEVICES: [&str; 2] = ["a", "b"];
/// Who a key can be moved to: either device, or `c`, whom neither device holds a key for.
const OWNERS: [&str; 3] = ["a", "b", "c"];

fn secret_of(owner: &str) -> [u8; 32] {
    [match owner {
        "a" => 0x0a,
        "b" => 0x0b,
        _ => 0x0c,
    }; 32]
}

fn key_of(owner: &str) -> String {
    hex(&MemorySigner::from_secret(secret_of(owner)).author())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The owner whose key this is, or the key itself.
fn author_name(author: &str) -> String {
    OWNERS.iter().find(|o| key_of(o) == author).map_or_else(|| author.to_owned(), |o| (*o).to_owned())
}

/// The names of records by id, and back. A run keeps one, as both devices hold the same records.
#[derive(Default)]
struct Names {
    by_id: BTreeMap<String, String>,
    by_name: BTreeMap<String, String>,
}

impl Names {
    fn add(&mut self, name: String, id: String) {
        self.by_id.insert(id.clone(), name.clone());
        self.by_name.insert(name, id);
    }
    /// The id a step means by a name. A name that wrote nothing means an id that nothing has.
    fn id(&self, name: &str) -> String {
        self.by_name.get(name).cloned().unwrap_or_else(|| format!("nothing named {name}"))
    }
    fn name(&self, id: &str) -> String {
        match self.by_id.get(id) {
            Some(name) => name.clone(),
            None if id.starts_with("nothing named ") => id.to_owned(),
            None => format!("unnamed {id}"),
        }
    }
    fn names(&self, ids: &[String]) -> Vec<String> {
        let mut out: Vec<String> = ids.iter().map(|id| self.name(id)).collect();
        out.sort();
        out
    }
    /// Names the key moves among these records, each by what it moves and the step it follows.
    fn learn(&mut self, records: &[&Record]) {
        let mut more = true;
        while more {
            more = false;
            for record in records {
                let [moves, under] = record.refs.as_slice() else { continue };
                if record.concept != KEY_MOVE || self.by_id.contains_key(&record.id) || moves.role != "moves" || under.role != "under" {
                    continue;
                }
                if !self.by_id.contains_key(&moves.target) || !self.by_id.contains_key(&under.target) {
                    continue;
                }
                let name = format!("move {} under {}", self.name(&moves.target), self.name(&under.target));
                self.add(name, record.id.clone());
                more = true;
            }
        }
    }
}

/// Two devices of this crate, and the remote they share.
struct TwoDevices {
    logs: BTreeMap<&'static str, Log>,
    remote: MemoryRemote,
    names: Names,
    places: BTreeMap<String, Place>,
}

impl TwoDevices {
    fn open() -> TwoDevices {
        let one = |device: &str| {
            Log::open(Parts {
                engine: Box::new(MemoryEngine::default()),
                vault: Box::new(MemoryVault::default()),
                door: Box::new(App),
                signer: Some(Box::new(MemorySigner::from_secret(secret_of(device)))),
                interest: None,
            })
            .expect("a log opens in memory")
        };
        let logs = DEVICES.iter().map(|d| (*d, one(d))).collect();
        TwoDevices { logs, remote: MemoryRemote::default(), names: Names::default(), places: BTreeMap::new() }
    }

    /// Takes the `n`th step of a run, and gives what it said. A refused step says only that.
    fn take(&mut self, n: usize, step: &Value) -> Value {
        self.said(n, step).unwrap_or_else(|_| json!("refused"))
    }

    fn said(&mut self, n: usize, step: &Value) -> Result<Value, LogError> {
        let text = |name: &str| step[name].as_str().expect("a step names its device").to_owned();
        let on = text("on");
        let log = &self.logs[on.as_str()];
        let ids: Vec<String> =
            step["records"].as_array().map(|names| names.iter().map(|x| self.names.id(x.as_str().expect("a name"))).collect()).unwrap_or_default();
        Ok(match step["do"].as_str().expect("a step says what to do") {
            "append" => {
                let drafts: Vec<Draft> = step["drafts"]
                    .as_array()
                    .expect("drafts")
                    .iter()
                    .map(|d| Draft {
                        concept: d["concept"].as_str().expect("a concept").into(),
                        stamp: d["stamp"].as_i64().expect("a stamp"),
                        entity: d["entity"].as_str().expect("an entity").into(),
                        refs: d["refs"]
                            .as_array()
                            .expect("refs")
                            .iter()
                            .map(|r| Relation {
                                role: r["role"].as_str().expect("a role").into(),
                                target: self.names.id(r["target"].as_str().expect("a target")),
                            })
                            .collect(),
                        body: d["body"].clone(),
                    })
                    .collect();
                let made = log.append(&drafts)?;
                for (i, id) in made.iter().enumerate() {
                    self.names.add(format!("{n}.{i}"), id.clone());
                }
                json!({ "wrote": made.iter().map(|id| self.names.name(id)).collect::<Vec<_>>() })
            }
            "redact" => {
                let moved = log.redact(&ids, step["stamp"].as_i64().expect("a stamp"))?;
                json!({ "moved": self.names.names(&moved.moved), "left": self.names.names(&moved.left) })
            }
            "share" => {
                let keys = log.keys(&ids)?;
                let accepted = self.logs[text("to").as_str()].accept(&keys)?;
                json!({ "given": keys.len(), "taken": accepted.taken, "refused": self.names.names(&accepted.refused) })
            }
            "move" => {
                let to = key_of(&text("to"));
                let moved = log.move_to(&ids, step["stamp"].as_i64().expect("a stamp"), Some(&to))?;
                json!({ "moved": self.names.names(&moved.moved), "left": self.names.names(&moved.left) })
            }
            "hand" => {
                let keys = log.handover(&ids)?;
                let accepted = self.logs[text("to").as_str()].accept(&keys)?;
                let given: Vec<String> = keys.keys().cloned().collect();
                json!({ "given": self.names.names(&given), "taken": accepted.taken, "refused": self.names.names(&accepted.refused) })
            }
            "handed" => {
                log.handed(&ids)?;
                json!("handed")
            }
            "push" => json!({ "sent": log.push(&self.remote)? }),
            "pull" => {
                let pulled = log.pull(&self.remote, self.places.get(&on))?;
                self.places.insert(on, pulled.place.clone());
                json!({ "taken": pulled.taken, "refused": pulled.refused.len(), "waiting": pulled.waiting.len() })
            }
            "cut" => {
                log.cut(step["concept"].as_str().expect("a concept"))?;
                json!("cut")
            }
            other => panic!("no step {other}"),
        })
    }

    /// What each device shows now.
    fn seen(&mut self, said: Value) -> Value {
        let all: Vec<(&str, Vec<Row>)> =
            self.logs.iter().map(|(d, log)| (*d, log.scan(&Scan::default()).expect("a log can be read"))).collect();
        self.names.learn(&all.iter().flat_map(|(_, rows)| rows.iter().map(|row| &row.record)).collect::<Vec<_>>());
        let mut out = json!({ "said": said });
        for (device, rows) in &all {
            let verified = self.logs[device].verify().expect("a log can be checked");
            let mut rows: Vec<Value> = rows.iter().map(|row| self.row(row)).collect();
            rows.sort_by(|x, y| x["name"].as_str().cmp(&y["name"].as_str()));
            out[*device] = json!({ "rows": rows, "checked": verified.records, "refused": verified.refused.len() });
        }
        out
    }

    fn row(&self, row: &Row) -> Value {
        let r = &row.record;
        let content = match &row.content {
            Content::Open if r.concept == KEY_MOVE => {
                // Its signature covers the ids, which differ: that it is signed is what both can show.
                let to = match &r.body["to"] {
                    Value::String(to) => Value::from(author_name(to)),
                    other => other.clone(),
                };
                json!({ "open": { "to": to, "signed": r.body["signature"].is_string() } })
            }
            Content::Open => json!({ "open": r.body }),
            Content::Sealed => json!("sealed"),
            Content::Redacted(moves) => json!({ "redacted": self.names.names(moves) }),
            Content::Moved(moves) => json!({ "moved": self.names.names(moves) }),
            Content::Invalid(_) => json!("invalid"),
        };
        json!({
            "name": self.names.name(&r.id),
            "concept": r.concept,
            "author": author_name(&r.author),
            "stamp": r.stamp,
            "entity": r.entity,
            "refs": r.refs.iter().map(|x| json!({ "role": x.role, "target": self.names.name(&x.target) })).collect::<Vec<_>>(),
            "content": content,
        })
    }
}

#[test]
fn every_run_shows_here_what_it_shows_in_typescript() {
    let runs: Vec<Value> = serde_json::from_str(include_str!("../../../packages/penlog/vectors/bisim.json")).expect("the runs are JSON");
    assert_eq!(runs.len(), 24);
    let mut steps = 0;
    for run in &runs {
        let seed = &run["seed"];
        let mut devices = TwoDevices::open();
        let seen = run["seen"].as_array().expect("what was seen");
        for (n, step) in run["steps"].as_array().expect("steps").iter().enumerate() {
            let said = devices.take(n, step);
            let here = devices.seen(said);
            assert!(
                here == seen[n],
                "run {seed} differs after step {n}, {step}\n typescript: {}\n rust:       {}",
                seen[n],
                here
            );
            steps += 1;
        }
    }
    assert!(steps > 300);
}
