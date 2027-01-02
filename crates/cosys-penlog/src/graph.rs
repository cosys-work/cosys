//! Which records lead to which, for rules and graph questions.
//!
//! A graph holds each record's id, kind and links, and nothing of what a record says or whose it is. A record that
//! is closed here or was redacted keeps its links, so it stays in. What can be reached only grows with the log.
//!
//! Rules are written by the app with Ascent, which compiles them into it. `kinds` and `links` are the rows of two
//! relations, as they stand:
//!
//! ```
//! use cosys_penlog::Graph;
//!
//! ascent::ascent! {
//!     struct Vouched;
//!     relation link(String, String, String);
//!     // Vouched for by the root, or by someone who is.
//!     relation vouched(String);
//!     vouched(to) <-- link(from, role, to), if from == "root" && role == "vouches";
//!     vouched(to) <-- vouched(from), link(from, role, to), if role == "vouches";
//! }
//!
//! let link = |a: &str, role: &str, b: &str| (a.to_string(), role.to_string(), b.to_string());
//! let graph = Graph { links: vec![link("root", "vouches", "a"), link("a", "vouches", "b"), link("c", "vouches", "d")], ..Graph::default() };
//! let mut rules = Vouched { link: graph.links, ..Vouched::default() };
//! rules.run();
//! rules.vouched.sort();
//! assert_eq!(rules.vouched, [("a".to_string(),), ("b".to_string(),)]);
//! ```

use std::collections::{BTreeMap, BTreeSet};

use crate::log::{Log, LogError, Past, Row, Scan};
use crate::semiring::Link;
use crate::signed::{ATTEST, COMMITMENT, KEY_MOVE, SIGNATURE};

/// Which way to go from a record.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Way {
    /// To what it names.
    Out,
    /// To what names it.
    In,
}

/// A log's records and links, as they stood when it was read.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Graph {
    /// The id and the concept of each record.
    pub kinds: Vec<(String, String)>,
    /// Who names whom: the record, the role and the other, which may not be held yet. In order, each once.
    pub links: Vec<(String, String, String)>,
}

impl Graph {
    /// Reads the whole log. Its own records of keys, signatures and commitments are left out.
    pub fn of(log: &Log) -> Result<Graph, LogError> {
        Ok(Graph::from_rows(log.scan(&Scan::default())?))
    }

    /// Reads the log as it stood at a point (`Log::as_of`).
    pub fn as_of(past: &Past) -> Result<Graph, LogError> {
        Ok(Graph::from_rows(past.scan(&Scan::default())?))
    }

    fn from_rows(rows: Vec<Row>) -> Graph {
        let mut graph = Graph::default();
        for row in rows {
            let r = row.record;
            if [KEY_MOVE, SIGNATURE, COMMITMENT, ATTEST].contains(&r.concept.as_str()) {
                continue;
            }
            graph.links.extend(r.refs.into_iter().map(|x| (r.id.clone(), x.role, x.target)));
            graph.kinds.push((r.id, r.concept));
        }
        graph.links.sort();
        graph.links.dedup();
        graph
    }

    /// Every link on every path from these records: why they are so, or going in, what they affect. With `roles`,
    /// only by links in one of them.
    pub fn lineage(&self, ids: &[&str], way: Way, roles: Option<&[&str]>) -> Vec<&(String, String, String)> {
        let mut by: BTreeMap<&str, Vec<&(String, String, String)>> = BTreeMap::new();
        for link in &self.links {
            if roles.is_none_or(|of| of.contains(&link.1.as_str())) {
                by.entry(ends(link, way).0).or_default().push(link);
            }
        }
        let mut seen: BTreeSet<&str> = ids.iter().copied().collect();
        let mut next: Vec<&str> = seen.iter().copied().collect();
        let mut found = Vec::new();
        while let Some(at) = next.pop() {
            for &link in by.get(at).into_iter().flatten() {
                found.push(link);
                let to = ends(link, way).1;
                if seen.insert(to) {
                    next.push(to);
                }
            }
        }
        found.sort();
        found
    }

    /// These links for [`crate::semiring::paths`], each said by the record it goes out from and with a weight of one.
    pub fn along(&self, way: Way, roles: Option<&[&str]>) -> Vec<Link> {
        let taken = self.links.iter().filter(|link| roles.is_none_or(|of| of.contains(&link.1.as_str())));
        taken
            .map(|link| {
                let (from, to) = ends(link, way);
                Link { record: link.0.clone(), from: from.to_owned(), to: to.to_owned(), weight: 1.0 }
            })
            .collect()
    }

    /// Every record some steps away. One of `ids` is among them only when a link leads back to it.
    pub fn reach(&self, ids: &[&str], way: Way, roles: Option<&[&str]>) -> BTreeSet<&str> {
        self.lineage(ids, way, roles).into_iter().map(|link| ends(link, way).1).collect()
    }
}

fn ends(link: &(String, String, String), way: Way) -> (&str, &str) {
    match way {
        Way::Out => (&link.0, &link.2),
        Way::In => (&link.2, &link.0),
    }
}
