//! What a holder says once it has erased something. A receipt is **an attestation and no proof**: the
//! holder signs that the keys of these records are destroyed here, what is left that was made from them, and how many days a
//! backup may still have them. Nobody can tell from it that no other copy was kept, so never show it as proof.
//!
//! It is written open, since it names ids and no content, and has to be read by whoever asked. `receipts.ts` in `@cosys/penlog`
//! is the same.

use serde_json::{json, Value};

use crate::kinds::RecordKind;
use crate::log::{Log, LogError};
use crate::record::Relation;
use crate::sealed::Draft;

pub const ERASURE_RECEIPT: &str = "erasure-receipt@1";
/// The role that points from a receipt to the request it answers.
pub const ANSWERS: &str = "answers";
/// The role that points to a record whose key was destroyed here.
pub const ERASED: &str = "erased";
/// The role that points to a record that was asked for and is not erased, or that was made from one and still says something of it.
pub const REMAINS: &str = "remains";

/// What became of records that were asked to be erased.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Erasure {
    /// Those whose key was destroyed.
    pub erased: Vec<String>,
    /// Any that can still be opened here or is not held, and what was made from one and was not erased with it.
    pub remains: Vec<String>,
}

/// The kind of a receipt, to give to [`Kinds`](crate::Kinds) with the app's own. Its body has an `outcome`, which is `partial` when something
/// `remains`, and `backupDays`: for how many days after its stamp a backup of this holder may still have what was erased.
pub fn erasure_receipt() -> Result<RecordKind, String> {
    let rule = |body: &Value| {
        let fields = body.as_object().ok_or("a receipt has an outcome and days")?;
        if !matches!(body["outcome"].as_str(), Some("complete" | "partial")) {
            return Err("an outcome is complete or partial".into());
        }
        if body["backupDays"].as_u64().is_none_or(|days| days >= 1 << 53) {
            return Err("days are a whole number".into());
        }
        if fields.len() == 2 { Ok(()) } else { Err("a receipt has an outcome and days, and nothing else".into()) }
    };
    Ok(RecordKind::checked(ERASURE_RECEIPT, rule)?.plain())
}

/// The receipt for the request with the id `answers` to erase these records, to append once they were redacted. The log is asked what
/// became of each, so that a receipt says only what holds here. `None` when none of them is erased. `backup_days` is
/// [`Backup::days`](crate::Backup::days) of the backup that this holder keeps, and 0 for one that keeps none.
pub fn receipt_of(log: &Log, ids: &[String], answers: &str, stamp: i64, backup_days: u32) -> Result<Option<Draft>, LogError> {
    let Erasure { erased, remains } = log.erasure(ids)?;
    if erased.is_empty() {
        return Ok(None);
    }
    let outcome = if remains.is_empty() { "complete" } else { "partial" };
    let to = |role: &'static str| move |target: String| Relation { role: role.into(), target };
    let refs = std::iter::once(to(ANSWERS)(answers.to_owned())).chain(erased.into_iter().map(to(ERASED))).chain(remains.into_iter().map(to(REMAINS)));
    Ok(Some(Draft {
        concept: ERASURE_RECEIPT.into(),
        entity: answers.to_owned(),
        stamp,
        refs: refs.collect(),
        body: json!({ "outcome": outcome, "backupDays": backup_days }),
    }))
}
