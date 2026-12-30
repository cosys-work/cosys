//! The plain store in a Postgres behind PostgREST, which gives a database an HTTP API. Each call is one request and one
//! transaction. It does less than the others: nothing on the server's disk is encrypted here, and a deleted key stays in the
//! table's old pages until a vacuum.

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;

use cosys_penlog::*;
use serde_json::{json, Value};

use crate::{signer, Kept, CONCEPT, TOGETHER};

const TABLES: &str = "
    create table rec (id text primary key, concept text not null, author text not null, stamp bigint not null, refs jsonb not null, body jsonb not null);
    create index on rec (concept);
    create table keys (id text primary key, key text not null);
    create function save(recs json, ks json) returns void language sql as $$
      insert into keys select * from json_populate_recordset(null::keys, ks) on conflict do nothing;
      insert into rec select * from json_populate_recordset(null::rec, recs) on conflict do nothing $$;
    create function readable(of text) returns table (rec json, key text) language sql stable as $$
      select row_to_json(rec), keys.key from rec left join keys using (id) where concept = of $$;
    create function missing(ids text[]) returns setof text language sql stable as $$
      select x from unnest(ids) x where not exists (select 1 from rec where id = x) $$;
    create function redact(recs json, ids text[]) returns void language sql as $$
      insert into rec select * from json_populate_recordset(null::rec, recs);
      delete from keys where id = any(ids) $$;";

/// Makes a schema anew in this Postgres.
pub fn fresh(url: &str, schema: &str, sql: &str) {
    let mut db = postgres::Client::connect(url, postgres::NoTls).unwrap();
    db.batch_execute(&format!("drop schema if exists {schema} cascade; create schema {schema}; set search_path = {schema}; {sql}")).unwrap();
}

/// Makes the plain store's schemas, which PostgREST has to be told to serve.
pub fn lay_out(url: &str) {
    ["plain_here", "plain_there"].iter().for_each(|schema| fresh(url, schema, TABLES));
    let mut db = postgres::Client::connect(url, postgres::NoTls).unwrap();
    db.batch_execute("notify pgrst, 'reload schema'").unwrap();
    std::thread::sleep(std::time::Duration::from_secs(2));
}

pub struct OverHttp {
    to: BufReader<TcpStream>,
    schema: String,
}

impl OverHttp {
    pub fn at(address: &str, schema: &str) -> OverHttp {
        let stream = TcpStream::connect(address).unwrap();
        stream.set_nodelay(true).unwrap();
        OverHttp { to: BufReader::new(stream), schema: schema.into() }
    }

    /// Calls a function on the one connection that is kept open.
    fn call(&mut self, name: &str, given: Value) -> Value {
        let body = given.to_string();
        let head = format!(
            "POST /rpc/{name} HTTP/1.1\r\nHost: localhost\r\nContent-Profile: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n",
            self.schema,
            body.len()
        );
        self.to.get_mut().write_all(&[head.as_bytes(), body.as_bytes()].concat()).unwrap();
        let status = self.line();
        let (mut size, mut chunked) = (0, false);
        loop {
            let line = self.line().to_ascii_lowercase();
            match line.split_once(':') {
                Some(("content-length", n)) => size = n.trim().parse().unwrap(),
                Some(("transfer-encoding", how)) => chunked = how.trim() == "chunked",
                Some(_) => {}
                None => break,
            }
        }
        let mut out = Vec::new();
        if chunked {
            loop {
                let n = usize::from_str_radix(&self.line(), 16).unwrap();
                self.take(n, &mut out);
                self.line();
                if n == 0 {
                    break;
                }
            }
        } else {
            self.take(size, &mut out);
        }
        assert!(status.contains(" 20"), "{name}: {status} {}", String::from_utf8_lossy(&out));
        if out.is_empty() { Value::Null } else { serde_json::from_slice(&out).unwrap() }
    }
    fn line(&mut self) -> String {
        let mut line = String::new();
        self.to.read_line(&mut line).unwrap();
        line.trim_end().to_owned()
    }
    fn take(&mut self, n: usize, out: &mut Vec<u8>) {
        assert_eq!((&mut self.to).take(n as u64).read_to_end(out).unwrap(), n);
    }

    fn readable(&mut self) -> Vec<(Record, Option<Key>)> {
        let rows = self.call("readable", json!({ "of": CONCEPT }));
        let read = |row: &Value| (record_of(&row["rec"]), row["key"].as_str().map(key_of));
        rows.as_array().unwrap().iter().map(read).collect()
    }
}

fn row_of(r: &Record) -> Value {
    let refs: Vec<Value> = r.refs.iter().map(|x| json!([x.role, x.target])).collect();
    json!({ "id": r.id, "concept": r.concept, "author": r.author, "stamp": r.stamp, "refs": refs, "body": r.body })
}
fn record_of(row: &Value) -> Record {
    let text = |name: &str| row[name].as_str().unwrap().to_owned();
    let refs = row["refs"].as_array().unwrap().iter().map(|x| (x[0].as_str().unwrap(), x[1].as_str().unwrap()).into());
    let (stamp, body) = (row["stamp"].as_i64().unwrap(), row["body"].clone());
    Record { id: text("id"), concept: text("concept"), author: text("author"), stamp, entity: String::new(), refs: refs.collect(), body }
}
fn hex_of(key: &Key) -> String {
    key.as_bytes().iter().map(|b| format!("{b:02x}")).collect()
}
fn key_of(hex: &str) -> Key {
    let mut key = [0; 32];
    key.iter_mut().enumerate().for_each(|(i, b)| *b = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap());
    Key::from_bytes(key)
}

impl Kept for OverHttp {
    fn save(&mut self, drafts: &[Draft]) -> Vec<String> {
        let (mut rows, mut keys, mut ids) = (Vec::new(), Vec::new(), Vec::new());
        for draft in drafts {
            let key = Key::random().unwrap();
            let r = seal(draft, &signer(), &key).unwrap();
            rows.push(row_of(&r));
            keys.push(json!({ "id": r.id, "key": hex_of(&key) }));
            ids.push(r.id);
        }
        self.call("save", json!({ "recs": rows, "ks": keys }));
        ids
    }
    fn latest(&mut self, entity: &str) -> usize {
        let (mut replaced, mut found) = (HashSet::new(), Vec::new());
        for (r, key) in self.readable() {
            let Some(key) = key else { continue };
            if open(&r, &key).unwrap().entity == entity {
                replaced.extend(r.refs.iter().map(|x| x.target.clone()));
                found.push(r.id);
            }
        }
        found.iter().filter(|id| !replaced.contains(*id)).count()
    }
    fn redact(&mut self, ids: &[String]) {
        let of = |id: &String| KeyMove { record: id.clone(), under: id.clone(), to: None };
        let moves: Vec<Value> = ids.iter().map(|id| row_of(&move_key(&of(id), 9, &signer()).unwrap())).collect();
        self.call("redact", json!({ "recs": moves, "ids": ids }));
    }
    fn send(&mut self) -> MemoryRemote {
        let remote = MemoryRemote::default();
        let mut records: Vec<Record> = self.readable().into_iter().map(|(r, _)| r).collect();
        records.sort_by_key(|r| r.stamp);
        for some in records.chunks(TOGETHER) {
            let tile = Tile::pack(some.to_vec()).unwrap();
            remote.put(&tile.id, &tile.bytes).unwrap();
        }
        remote
    }
    fn pull(&mut self, remote: &MemoryRemote) {
        for name in remote.list().unwrap() {
            let tile = Tile::read(&remote.get(&name).unwrap().unwrap()).unwrap();
            let ids: Vec<&String> = tile.records.iter().map(|r| &r.id).collect();
            let missing = self.call("missing", json!({ "ids": ids }));
            let missing: HashSet<&str> = missing.as_array().unwrap().iter().filter_map(Value::as_str).collect();
            let fresh: Vec<&Record> = tile.records.iter().filter(|r| missing.contains(r.id.as_str())).collect();
            fresh.iter().for_each(|r| drop(check(r).unwrap()));
            if !fresh.is_empty() {
                self.call("save", json!({ "recs": fresh.into_iter().map(row_of).collect::<Vec<_>>(), "ks": [] }));
            }
        }
    }
}
