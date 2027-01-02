//! A CouchDB database as a mailbox, in the layout of `couchRemote` in `@cosys/penlog`: a document for
//! each name, with its bytes attached. The app sends the requests, since this crate makes no network call.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use serde_json::{json, Value};

use crate::mailbox::Keeper;
use crate::remote::Tail;

/// Sends a request to a database or a bucket, signed in as the app does, and gives the answer's status and body.
/// `path` follows its address, escaped already, and is empty for the database itself. A body is JSON for CouchDB.
pub trait Http {
    fn send(&self, method: &str, path: &str, body: Option<&[u8]>) -> Result<(u16, Vec<u8>), String>;
}

pub struct Couch<H>(H);

impl<H: Http> Couch<H> {
    /// Opens the database, or makes it when it is not there and the sign-in may.
    pub fn open(http: H) -> Result<Couch<H>, String> {
        match http.send("GET", "", None)?.0 {
            200 => {}
            404 => match http.send("PUT", "", None)?.0 {
                // 412: another device made it in between.
                201 | 202 | 412 => {}
                status => return Err(failed("make", status)),
            },
            status => return Err(failed("open", status)),
        }
        Ok(Couch(http))
    }

    /// For a database that was opened before.
    pub fn at(http: H) -> Couch<H> {
        Couch(http)
    }

    fn json(&self, what: &str, path: &str) -> Result<Value, String> {
        match self.0.send("GET", path, None)? {
            (200, body) => serde_json::from_slice(&body).map_err(|_| format!("CouchDB {what}: its answer is not JSON")),
            (status, _) => Err(failed(what, status)),
        }
    }
}

fn failed(what: &str, status: u16) -> String {
    format!("CouchDB {what}: {status}")
}

/// A point may hold any character, and goes into an address.
pub(crate) fn escaped(text: &str) -> String {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b"-_.~".contains(&b);
    text.bytes().map(|b| if plain(b) { char::from(b).to_string() } else { format!("%{b:02X}") }).collect()
}

impl<H: Http> Keeper for Couch<H> {
    fn list(&self) -> Result<Vec<String>, String> {
        let found = self.json("list", "/_all_docs")?;
        let rows = found["rows"].as_array().ok_or("CouchDB list: no rows")?;
        Ok(rows.iter().filter_map(|row| row["id"].as_str().map(str::to_owned)).collect())
    }

    fn since(&self, after: Option<&str>) -> Result<Tail, String> {
        let from = |point: &str| self.0.send("GET", &format!("/_changes?since={}", escaped(point)), None);
        let (mut status, mut body) = from(after.unwrap_or("0"))?;
        // A point that it cannot read, such as one of a database that was made anew since.
        let lost = after.is_some() && matches!(status, 400 | 404);
        if lost {
            (status, body) = from("0")?;
        }
        if status != 200 {
            return Err(failed("changes", status));
        }
        let said: Value = serde_json::from_slice(&body).map_err(|_| "CouchDB changes: its answer is not JSON")?;
        let results = said["results"].as_array().ok_or("CouchDB changes: no results")?;
        let there = results.iter().filter(|x| x["deleted"] != true);
        let up_to = match &said["last_seq"] {
            Value::String(point) => point.clone(),
            Value::Number(point) => point.to_string(),
            _ => return Err("CouchDB changes: no last_seq".into()),
        };
        Ok(Tail {
            names: there.filter_map(|x| x["id"].as_str().map(str::to_owned)).collect(),
            up_to: Some(up_to),
            whole: after.is_none() || lost,
            takes: Default::default(),
        })
    }

    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        match self.0.send("GET", &format!("/{name}/tile"), None)? {
            (200, body) => Ok(Some(body)),
            (404, _) => Ok(None),
            (status, _) => Err(failed("get", status)),
        }
    }

    /// The document names its bytes without giving them.
    fn has(&self, name: &str) -> Result<bool, String> {
        match self.0.send("GET", &format!("/{name}"), None)?.0 {
            200 => Ok(true),
            404 => Ok(false),
            status => Err(failed("get", status)),
        }
    }

    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        let doc = json!({ "_attachments": { "tile": { "content_type": "application/octet-stream", "data": STANDARD.encode(bytes) } } });
        match self.0.send("PUT", &format!("/{name}"), Some(doc.to_string().as_bytes()))?.0 {
            // 409: it is there.
            200..=299 | 409 => Ok(()),
            status => Err(failed("put", status)),
        }
    }

    /// The database drops the bytes when it next compacts, which it does by itself.
    fn remove(&self, name: &str) -> Result<(), String> {
        // Another device may remove it at the same time, and then its revision is another or none.
        for _ in 0..3 {
            let (status, body) = self.0.send("GET", &format!("/{name}"), None)?;
            if status == 404 {
                return Ok(());
            }
            let doc: Value = serde_json::from_slice(&body).unwrap_or_default();
            let (200, Some(rev)) = (status, doc["_rev"].as_str()) else { return Err(failed("remove", status)) };
            match self.0.send("DELETE", &format!("/{name}?rev={}", escaped(rev)), None)?.0 {
                200..=299 | 404 => return Ok(()),
                409 => {}
                status => return Err(failed("remove", status)),
            }
        }
        Err(failed("remove", 409))
    }
}
