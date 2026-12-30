//! A bucket on S3, or on a store that speaks it, as a mailbox. The app signs and sends the requests, since
//! this crate makes no network call. A bucket that keeps old versions keeps removed key sheets too, still sealed.

use crate::couch::{escaped, Http};
use crate::mailbox::Keeper;

/// `Http` here sends to the bucket's address, and a body is bytes.
pub struct S3<H> {
    http: H,
    prefix: String,
}

impl<H: Http> S3<H> {
    /// The bucket, with everything under `prefix`, as `mailbox/`.
    pub fn at(http: H, prefix: &str) -> S3<H> {
        S3 { http, prefix: prefix.to_owned() }
    }

    fn path(&self, name: &str) -> String {
        format!("/{}", self.prefix.split('/').map(escaped).collect::<Vec<_>>().join("/") + &escaped(name))
    }
}

fn failed(what: &str, status: u16) -> String {
    format!("S3 {what}: {status}")
}

/// What stands in each `<tag>` of a listing.
fn all<'x>(xml: &'x str, tag: &str) -> impl Iterator<Item = String> + 'x {
    let (open, close) = (format!("<{tag}>"), format!("</{tag}>"));
    let mut rest = xml;
    std::iter::from_fn(move || {
        let from = rest.find(&open)? + open.len();
        let to = from + rest[from..].find(&close)?;
        let text = &rest[from..to];
        rest = &rest[to..];
        // `&amp;` last, so that what it leaves is not read again.
        Some(text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&#34;", "\"").replace("&amp;", "&"))
    })
}

impl<H: Http> Keeper for S3<H> {
    fn list(&self) -> Result<Vec<String>, String> {
        let mut names = Vec::new();
        let mut next: Option<String> = None;
        loop {
            // In the order that a signature needs.
            let from = next.map(|token| format!("continuation-token={}&", escaped(&token))).unwrap_or_default();
            let (status, body) = self.http.send("GET", &format!("/?{from}list-type=2&prefix={}", escaped(&self.prefix)), None)?;
            if status != 200 {
                return Err(failed("list", status));
            }
            let xml = String::from_utf8(body).map_err(|_| "S3 list: its answer is not text")?;
            names.extend(all(&xml, "Key").filter_map(|key| Some(key.strip_prefix(&self.prefix)?.to_owned())));
            next = all(&xml, "NextContinuationToken").next();
            if next.is_none() {
                return Ok(names);
            }
        }
    }

    fn get(&self, name: &str) -> Result<Option<Vec<u8>>, String> {
        match self.http.send("GET", &self.path(name), None)? {
            (200, body) => Ok(Some(body)),
            (404, _) => Ok(None),
            (status, _) => Err(failed("get", status)),
        }
    }

    fn put(&self, name: &str, bytes: &[u8]) -> Result<(), String> {
        match self.http.send("PUT", &self.path(name), Some(bytes))?.0 {
            200..=299 => Ok(()),
            status => Err(failed("put", status)),
        }
    }

    fn remove(&self, name: &str) -> Result<(), String> {
        match self.http.send("DELETE", &self.path(name), None)?.0 {
            200..=299 | 404 => Ok(()),
            status => Err(failed("remove", status)),
        }
    }
}
