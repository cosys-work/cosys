//! The tables of versions say what the log says, whatever came, in any order.

use std::collections::BTreeSet;

use cosys_penlog::*;
use rusqlite::Connection;
use serde_json::{json, Value};

struct Anything;
impl Door for Anything {
    fn may_write(&self, _: &Record) -> Verdict {
        Verdict::Yes
    }
    fn content(&self, _: &str, content: Opened) -> Result<Opened, String> {
        Ok(content)
    }
}

fn log(who: u8) -> Log {
    Log::open(Parts {
        engine: Box::new(MemoryEngine::default()),
        vault: Box::new(MemoryVault::default()),
        door: Box::new(Anything),
        signer: Some(Box::new(MemorySigner::from_secret([who; 32]))),
        interest: None,
    })
    .unwrap()
}

fn view(concept: &str) -> View {
    let columns = json!({
        "ward": { "path": "at.ward", "type": "text" }, "beds": { "path": "beds", "type": "int" }, "cost": { "path": "cost", "type": "real" },
        "is_open": { "path": "open", "type": "bool" }, "of": { "path": "@ref.about", "type": "text" },
    });
    View::from_json(&json!({ "concept": concept, "columns": columns })).unwrap()
}
fn visits() -> Vec<VersionedTable> {
    vec![VersionedTable::new("visit", view("visit@1")).unwrap().found_by(&["ward", "is_open"]).unwrap(), VersionedTable::new("other", view("other@1")).unwrap()]
}
fn tables() -> VersionedTables {
    VersionedTables::on(Connection::open_in_memory().unwrap(), visits()).unwrap()
}
/// The same, where a version is ended at a request.
fn asked_tables() -> VersionedTables {
    let tables = visits().into_iter().map(|x| x.ended_by("ask@1")).collect();
    VersionedTables::on(Connection::open_in_memory().unwrap(), tables).unwrap()
}
fn visit(entity: &str, stamp: i64, ward: &str, replaces: &[&str]) -> Draft {
    Draft {
        concept: "visit@1".into(),
        stamp,
        entity: entity.into(),
        refs: replaces.iter().map(|x| ("supersedes", *x).into()).collect(),
        body: json!({ "at": { "ward": ward }, "beds": stamp, "cost": 0.5, "open": stamp % 2 == 0 }),
    }
}
fn texts(rows: Vec<Vec<Value>>) -> BTreeSet<String> {
    rows.into_iter().map(|row| row[0].as_str().unwrap().to_owned()).collect()
}

#[test]
fn an_update_adds_a_row_and_the_past_stays() {
    let (log, mut tables) = (log(1), tables());
    let first = log.append(&[visit("v:1", 10, "north", &[])]).unwrap().remove(0);
    let second = log.append(&[visit("v:1", 21, "south", &[&first])]).unwrap().remove(0);
    tables.follow(&log).unwrap();
    assert_eq!(
        tables.ask("select id, ward, beds, cost, is_open, \"of\" from visit", &[]).unwrap(),
        [[json!(second), json!("south"), json!(21), json!(0.5), json!(0), Value::Null]]
    );
    assert_eq!(
        tables.ask("select ward, replaced_at from visit_versions order by stamp", &[]).unwrap(),
        [[json!("north"), json!(21)], [json!("south"), Value::Null]]
    );
    let then = "select ward from visit_versions where stamp <= ?1 and (replaced_at is null or replaced_at > ?1)";
    for (at, wards) in [(9, vec![]), (10, vec!["north"]), (20, vec!["north"]), (21, vec!["south"])] {
        assert_eq!(tables.ask(then, &[json!(at)]).unwrap(), wards.iter().map(|x| vec![json!(x)]).collect::<Vec<_>>());
    }
    for write in ["update visit_versions set ward = 'east'", "delete from visit_versions", "insert into penlog_at values (1, 2, '')", "drop view visit"] {
        assert!(matches!(tables.ask(write, &[]), Err(LogError::Projection(_))), "{write}");
    }
}

#[test]
fn a_question_goes_to_the_index_made_for_it() {
    let plan = tables().ask("explain query plan select id from visit where ward = 'north' and is_open = 1", &[]).unwrap();
    assert!(plan[0][3].as_str().unwrap().contains("visit_by_0"), "{plan:?}");
}

#[test]
fn what_is_redacted_leaves_the_file_and_leaves_a_doubt() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("tables.db");
    let log = log(1);
    let mut tables = VersionedTables::on(Connection::open(&path).unwrap(), visits()).unwrap();
    let first = log.append(&[visit("v:1", 1, "north", &[])]).unwrap().remove(0);
    let second = log.append(&[visit("v:1", 2, "a-secret-ward", &[&first])]).unwrap().remove(0);
    tables.follow(&log).unwrap();
    let on_disk = || std::fs::read_dir(folder.path()).unwrap().flat_map(|x| std::fs::read(x.unwrap().path()).unwrap()).collect::<Vec<u8>>();
    let holds = |text: &str| on_disk().windows(text.len()).any(|x| x == text.as_bytes());
    assert!(holds("a-secret-ward"));
    log.redact(&[second], 3).unwrap();
    tables.follow(&log).unwrap();
    assert!(!holds("a-secret-ward"));
    assert_eq!(tables.ask("select id, doubted from visit", &[]).unwrap(), [[json!(first), json!(1)]]);
}

/// The request, what answers it and the record itself may come in any order.
#[test]
fn a_record_that_was_deleted_is_no_longer_in_force() {
    let asked = "deletion-request@1";
    let log = log(1);
    let refs = |refs: &[(&str, &str)]| refs.iter().map(|x| (*x).into()).collect();
    let of = |concept: &str, entity: &str, stamp, refs| Draft { concept: concept.into(), stamp, entity: entity.into(), refs, body: Value::Null };
    let ids = log.append(&[visit("v:1", 1, "north", &[]), visit("v:1", 2, "south", &[]), visit("v:2", 3, "west", &[])]).unwrap();
    // It asks for everything about `v:1` that there was by then.
    let request = log.append(&[of(asked, "v:1", 5, refs(&[("asks", "*")]))]).unwrap().remove(0);
    let end = |id: &str, entity: &str, request: &str| of("visit@1", entity, 9, refs(&[("retracts", id), ("answers", request)]));
    let mixed = log.append(&[of(asked, "v:1", 5, refs(&[("asks", "*"), ("asks", &ids[1])]))]).unwrap().remove(0);
    let table = || VersionedTable::new("visit", view("visit@1")).unwrap();
    let mut strict = VersionedTables::on(Connection::open_in_memory().unwrap(), vec![table().ended_by(asked)]).unwrap();
    let mut plain = VersionedTables::on(Connection::open_in_memory().unwrap(), vec![table()]).unwrap();
    let wards = |tables: &VersionedTables| texts(tables.ask("select ward from visit", &[]).unwrap());
    let set = |all: &[&str]| all.iter().map(|x| (*x).to_owned()).collect::<BTreeSet<_>>();
    // The second is answered by a request that asks for nothing, and the third by one about another entity.
    log.append(&[end(&ids[0], "v:1", &request), end(&ids[1], "v:1", &mixed), end(&ids[2], "v:2", &request)]).unwrap();
    strict.follow(&log).unwrap();
    plain.follow(&log).unwrap();
    assert_eq!(wards(&strict), set(&["south", "west"]));
    assert_eq!(wards(&plain), set(&[]));
    assert_eq!(strict.ask("select replaced_at from visit_versions where stamp = 1", &[]).unwrap(), [[json!(9)]]);
    assert_eq!(strict.ask("select count(*) from visit_versions", &[]).unwrap(), [[json!(3)]]);

    // Here the answer comes before the request.
    let (later, between) = (crate::log(2), MemoryRemote::default());
    let mut tables = VersionedTables::on(Connection::open_in_memory().unwrap(), vec![table().ended_by(asked)]).unwrap();
    let id = later.append(&[visit("v:3", 1, "east", &[])]).unwrap().remove(0);
    let request = log.append(&[of(asked, "v:3", 5, refs(&[("asks", &id)]))]).unwrap().remove(0);
    later.append(&[end(&id, "v:3", &request)]).unwrap();
    tables.follow(&later).unwrap();
    assert_eq!(wards(&tables), set(&["east"]));
    log.push(&between).unwrap();
    later.pull(&between, None).unwrap();
    tables.follow(&later).unwrap();
    assert!(!wards(&tables).contains("east"));
}

#[test]
fn a_file_made_for_other_tables_is_made_again() {
    let folder = tempfile::tempdir().unwrap();
    let open = |tables| VersionedTables::on(Connection::open(folder.path().join("tables.db")).unwrap(), tables).unwrap();
    let log = log(1);
    log.append(&[visit("v:1", 1, "north", &[])]).unwrap();
    open(visits()).follow(&log).unwrap();
    assert_eq!(open(visits()).ask("select ward from visit", &[]).unwrap(), [[json!("north")]]);
    let mut other = open(vec![VersionedTable::new("stay", view("visit@1")).unwrap()]);
    assert!(other.ask("select * from visit", &[]).is_err());
    assert_eq!(other.ask("select ward from stay", &[]).unwrap(), Vec::<Vec<Value>>::new());
    other.follow(&log).unwrap();
    assert_eq!(other.ask("select ward from stay", &[]).unwrap(), [[json!("north")]]);
}

#[test]
fn a_table_that_cannot_be_is_refused() {
    for name in ["", "Visit", "a b", "x\"y", "sqlite_x", "penlog_at", "a_versions", "a_replaced"] {
        assert!(VersionedTable::new(name, view("visit@1")).is_err(), "{name}");
    }
    let of = |view: Value| VersionedTable::new("visit", View::from_json(&view).unwrap());
    assert!(of(json!({ "concept": "visit@1", "columns": { "stamp": { "path": "x", "type": "int" } } })).is_err());
    assert!(of(json!({ "concept": "visit@1", "each": { "kind": "links" }, "columns": {} })).is_err());
    assert!(of(json!({ "concept": "visit@1", "columns": {} })).unwrap().found_by(&["ward"]).is_err());
    let twice = vec![VersionedTable::new("visit", view("visit@1")).unwrap(), VersionedTable::new("visit", view("other@1")).unwrap()];
    assert!(VersionedTables::on(Connection::open_in_memory().unwrap(), twice).is_err());
}

/// For every entity, the versions in force and those in doubt are what the log gives, now and at any time in between.
#[test]
fn it_says_what_the_log_says_whatever_came() {
    let mut seed = 5u64;
    let mut below = |n: u64| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    let (mut doubts, mut replaced, mut ended) = (0, 0, 0);
    for _ in 0..12 {
        let (ana, bina, between) = (log(1), log(2), MemoryRemote::default());
        // One follows after every step, and one now and then.
        let mut each = [asked_tables(), asked_tables()];
        let mut late = [asked_tables(), asked_tables()];
        let mut ids: Vec<(String, String, usize)> = Vec::new();
        let mut requests: Vec<(String, String, String)> = Vec::new();
        for stamp in 1..60i64 {
            let who = below(2) as usize;
            let log = [&ana, &bina][who];
            match below(14) {
                0..=5 => {
                    let entity = format!("v:{}", below(4));
                    // Mostly of the same entity, and now and then of another or of the other concept.
                    let old: Vec<&str> = (0..below(3))
                        .filter_map(|_| {
                            let near: Vec<_> = ids.iter().filter(|x| x.1 == entity || x.0.starts_with('0')).collect();
                            (!near.is_empty()).then(|| near[below(near.len() as u64) as usize].0.as_str())
                        })
                        .collect();
                    let mut draft = visit(&entity, below(60) as i64, ["north", "south"][below(2) as usize], &old);
                    if below(8) == 0 {
                        draft.concept = "other@1".into();
                    }
                    draft.stamp += stamp;
                    let id = log.append(&[draft]).unwrap().remove(0);
                    if !ids.iter().any(|x| x.0 == id) {
                        ids.push((id, entity, who));
                    }
                }
                6 => {
                    let own: Vec<_> = ids.iter().filter(|x| x.2 == who).map(|x| x.0.clone()).collect();
                    if !own.is_empty() {
                        let one = own[below(own.len() as u64) as usize].clone();
                        let _ = log.redact(&[one], stamp);
                    }
                }
                7 => {
                    let own: Vec<_> = ids.iter().filter(|x| x.2 == who).map(|x| x.0.clone()).collect();
                    if let Ok(keys) = log.keys(&own) {
                        let _ = [&bina, &ana][who].accept(&keys);
                    }
                }
                10 if !ids.is_empty() => {
                    let (one, entity, _) = ids[below(ids.len() as u64) as usize].clone();
                    let asks = if below(2) == 0 { "*".to_owned() } else { one.clone() };
                    let refs = vec![("asks", asks.as_str()).into()];
                    let made = log.append(&[Draft { concept: "ask@1".into(), stamp, entity: entity.clone(), refs, body: json!({}) }]).unwrap().remove(0);
                    // The same program often ends it at once.
                    if below(2) == 0 {
                        let refs = vec![("retracts", one.as_str()).into(), ("answers", made.as_str()).into()];
                        log.append(&[Draft { concept: "visit@1".into(), stamp, entity: entity.clone(), refs, body: json!({}) }]).unwrap();
                    }
                    requests.push((made, one, entity));
                }
                11..=13 if !requests.is_empty() => {
                    // Mostly what was asked for, and now and then another.
                    let (request, mut one, mut entity) = requests[below(requests.len() as u64) as usize].clone();
                    if below(4) == 0 {
                        (one, entity, _) = ids[below(ids.len() as u64) as usize].clone();
                    }
                    let refs = vec![("retracts", one.as_str()).into(), ("answers", request.as_str()).into()];
                    log.append(&[Draft { concept: "visit@1".into(), stamp, entity, refs, body: json!({}) }]).unwrap();
                }
                8 => _ = log.push(&between).unwrap(),
                _ => _ = log.pull(&between, None).unwrap(),
            }
            for (n, log) in [&ana, &bina].into_iter().enumerate() {
                each[n].follow(log).unwrap();
                if below(9) == 0 {
                    late[n].follow(log).unwrap();
                    late[n].follow(log).unwrap();
                }
            }
            if stamp % 6 != 0 {
                continue;
            }
            for (n, log) in [&ana, &bina].into_iter().enumerate() {
                late[n].follow(log).unwrap();
                for (table, concept) in [("visit", "visit@1"), ("other", "other@1")] {
                    let all = |x: &VersionedTables| {
                        x.ask(&format!("select id, entity, stamp, replaced_at, doubted, ward from {table}_versions order by id"), &[]).unwrap()
                    };
                    assert_eq!(all(&each[n]), all(&late[n]));
                    for entity in (0..4).map(|x| format!("v:{x}")) {
                        let heads = log.heads(concept, &entity).unwrap();
                        let given = [json!(entity)];
                        let ask = |tail: &str| texts(each[n].ask(&format!("select id from {table} where entity = ?1{tail}"), &given).unwrap());
                        assert_eq!(ask(""), heads.rows.iter().map(|x| x.record.id.clone()).collect(), "{table} {entity}");
                        assert_eq!(ask(" and doubted = 1"), heads.doubted.iter().cloned().collect(), "{table} {entity}");
                        doubts += heads.doubted.len();
                        let rows = log.scan(&Scan { concepts: Some(vec![concept.into()]), entities: Some(vec![entity.clone()]), ..Scan::default() }).unwrap();
                        let open: Vec<Record> = rows.into_iter().filter(|x| x.content == Content::Open).map(|x| x.record).collect();
                        replaced += open.len() - heads.rows.len();
                        let asks = log.scan(&Scan { concepts: Some(vec!["ask@1".into()]), ..Scan::default() }).unwrap();
                        // Whether a record that ends one of these answers a request for it.
                        let counts = |x: &Record, old: &str| {
                            let old = open.iter().find(|x| x.id == old);
                            let is_answered = |q: &Row| x.refs.iter().any(|r| r.role == "answers" && r.target == q.record.id);
                            let asked = |q: &Row, old: &Record| match q.record.refs[0].target.as_str() {
                                "*" => old.stamp <= q.record.stamp,
                                id => id == old.id,
                            };
                            let is_about = |q: &Row| q.content != Content::Open || q.record.entity == entity;
                            old.is_some_and(|old| asks.iter().any(|q| is_answered(q) && is_about(q) && asked(q, old)))
                        };
                        let ends = |x: &Record| x.refs.iter().any(|x| x.role == "retracts");
                        ended += open
                            .iter()
                            .filter(|x| open.iter().any(|by| by.refs.iter().any(|r| r.role == "retracts" && r.target == x.id) && counts(by, &x.id)))
                            .count();
                        for at in [0, 20, 40, 70, 200] {
                            let come: Vec<&Record> = open.iter().filter(|x| x.stamp <= at).collect();
                            let gone: BTreeSet<&str> = come
                                .iter()
                                .flat_map(|x| x.refs.iter().map(move |r| (*x, r)))
                                .filter(|(x, r)| r.role == "supersedes" || (r.role == "retracts" && counts(x, &r.target)))
                                .map(|(_, r)| r.target.as_str())
                                .collect();
                            let then =
                                format!("select id from {table}_versions where entity = ?1 and stamp <= ?2 and (replaced_at is null or replaced_at > ?2)");
                            let want = come.iter().filter(|x| !ends(x)).map(|x| x.id.clone()).filter(|x| !gone.contains(x.as_str())).collect();
                            assert_eq!(texts(each[n].ask(&then, &[json!(entity), json!(at)]).unwrap()), want, "{table} {entity} at {at}");
                        }
                    }
                }
            }
        }
    }
    // Ids are random, and so is what refers to what: 20 to 40, 700 to 850 and 25 to 50 in eight runs.
    assert!(doubts > 5 && replaced > 200 && ended > 8, "{doubts} {replaced} {ended}");
}
