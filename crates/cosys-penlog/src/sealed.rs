//! A record's instance data, its entity and body, sealed under a key of its own.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

use crate::content::{content_bytes, read_content};
use crate::json::is_deep;
use crate::record::{Record, Relation};
use crate::signed::{author_of, check, envelope, hex, is_open, message, on_all_cores, open_body, sign, stored_open, unsigned, Kind, Refusal, Signer, KEY_MOVE, SIGNATURE};

/// Where a sealed body holds its content.
pub const SEALED: &str = "@sealed";
/// What PenLog shows in place of a body that was redacted. No body may use the name.
pub const REDACTED: &str = "@redacted";
/// What PenLog shows in place of a body whose key moved to another owner. No body may use the name.
pub const MOVED: &str = "@moved";
/// What PenLog in TypeScript shows in place of a body that its concept does not hold. No body may use the name.
pub const INVALID: &str = "@invalid";

pub(crate) fn is_reserved(body: &Value) -> bool {
    [SEALED, REDACTED, MOVED, INVALID].iter().any(|name| body.get(name).is_some())
}

/// The key of one record. It is wiped from here when dropped.
#[derive(Clone, PartialEq, Eq)]
pub struct Key([u8; 32]);

impl Key {
    /// A new key from the system's random source.
    pub fn random() -> Result<Key, Error> {
        let mut key = Key([0; 32]);
        getrandom::fill(&mut key.0).map_err(|_| Error::NoRandomness)?;
        Ok(key)
    }
    pub fn from_bytes(bytes: [u8; 32]) -> Key {
        Key(bytes)
    }
    /// For the vault, and for a reader the record is shared with.
    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
    pub fn hash(&self) -> [u8; 32] {
        Sha256::digest(self.0).into()
    }
    fn cipher(&self) -> XChaCha20Poly1305 {
        XChaCha20Poly1305::new(&self.0.into())
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

/// Never the key itself, in a log least of all.
impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Key(..)")
    }
}

/// A record before it is sealed. Its signer is its author, and its id is known once it is signed.
#[derive(Debug, Clone, PartialEq)]
pub struct Draft {
    pub concept: String,
    pub stamp: i64,
    pub entity: String,
    /// These stay readable for good, so a target is an id and never a name.
    pub refs: Vec<Relation>,
    pub body: Value,
}

/// What a sealed record holds.
#[derive(Debug, Clone, PartialEq)]
pub struct Opened {
    pub entity: String,
    pub body: Value,
}

/// Why a record could not be made or opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// The record is not what its author signed.
    Refused(Refusal),
    /// The signer gave no signature.
    NoSignature,
    /// The system gave no random bytes.
    NoRandomness,
    /// Moves, signatures and commitments are not sealed.
    ConceptIsNotSealed,
    /// Only commitments and attestations are stored open.
    ConceptIsSealed,
    /// `@sealed`, `@redacted`, `@moved` and `@invalid` are not names for a field.
    ReservedName,
    /// The key is not the one the record was sealed under.
    WrongKey,
    /// What was sealed under the key is not a record's content.
    Unreadable,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Refused(why) => why.fmt(f),
            Error::NoSignature => f.write_str("the signer gave no signature"),
            Error::NoRandomness => f.write_str("the system gave no random bytes"),
            Error::ConceptIsNotSealed => f.write_str("records of this concept are not sealed"),
            Error::ConceptIsSealed => f.write_str("records of this concept are sealed"),
            Error::ReservedName => f.write_str("@sealed, @redacted, @moved and @invalid are not names for a field, nor @signed and @body where it is written open"),
            Error::WrongKey => f.write_str("the key is another record's"),
            Error::Unreadable => f.write_str("what was sealed is not a record's content"),
        }
    }
}

impl std::error::Error for Error {}

/// The hash of the key that opens a stored record, or `None` when it is not sealed.
pub(crate) fn key_hash(record: &Record) -> Option<[u8; 32]> {
    record.body.as_object().and_then(envelope).map(|(_, hash)| hash)
}

/// Bound into the seal, so that sealed content cannot be passed off as another record's.
fn about(concept: &str, author: &[u8; 32], stamp: i64, refs: &[Relation]) -> Vec<u8> {
    message("penlog-seal/1", concept, author, stamp, refs, vec![])
}

/// A key seals one record once, so the nonce need not differ.
fn nonce() -> XNonce {
    XNonce::default()
}

/// Seals a draft under `key` and signs it. **Use a new key for every record**, and keep it in the vault
/// before the record is written: a record without its key can never be read.
pub fn seal(draft: &Draft, signer: &dyn Signer, key: &Key) -> Result<Record, Error> {
    sign(sealed(draft, signer, key)?, signer)
}

/// Seals many, each under its key, on as many cores as there are. One that is given no key is signed and written open.
pub(crate) fn seal_all(drafts: &[(Draft, Option<Key>)], signer: &(dyn Signer + Sync)) -> Result<Vec<Record>, Error> {
    let one = |(draft, key): &(Draft, Option<Key>)| key.as_ref().map_or_else(|| sign_open(draft, signer), |key| seal(draft, signer, key));
    on_all_cores(drafts, one).into_iter().collect()
}

/// The record that is still to be signed.
fn sealed(draft: &Draft, signer: &dyn Signer, key: &Key) -> Result<Record, Error> {
    if is_open(&draft.concept) || draft.concept == KEY_MOVE || draft.concept == SIGNATURE {
        return Err(Error::ConceptIsNotSealed);
    }
    if is_reserved(&draft.body) {
        return Err(Error::ReservedName);
    }
    if is_deep(&draft.body) {
        return Err(Error::Refused(Refusal::BodyIsTooDeep));
    }
    let plain = content_bytes(&draft.entity, &draft.body);
    let aad = about(&draft.concept, &signer.author(), draft.stamp, &draft.refs);
    let sealed = key.cipher().encrypt(&nonce(), Payload { msg: &plain, aad: &aad }).map_err(|_| Error::Unreadable)?;
    let body = Map::from_iter([
        (SEALED.to_owned(), Value::from(STANDARD.encode(sealed))),
        ("key".to_owned(), Value::from(hex(&key.hash()))),
    ]);
    Ok(unsigned(&draft.concept, draft.stamp, draft.refs.clone(), body))
}

/// Signs a draft and does not seal it, for a kind that is written open. **It can never be redacted**, since it has no key to
/// destroy, and whoever has the record can read it. The same draft signed twice is one record.
pub fn sign_open(draft: &Draft, signer: &dyn Signer) -> Result<Record, Error> {
    if is_open(&draft.concept) || draft.concept == KEY_MOVE || draft.concept == SIGNATURE {
        return Err(Error::ConceptIsNotSealed);
    }
    let body = stored_open(&draft.body)?;
    let record = unsigned(&draft.concept, draft.stamp, draft.refs.clone(), body);
    sign(Record { entity: draft.entity.clone(), ..record }, signer)
}

/// Checks a record that was written open and reads it.
pub fn read_open(record: &Record) -> Result<Opened, Error> {
    if check(record).map_err(Error::Refused)? != Kind::Plain {
        return Err(Error::Refused(Refusal::NotWrittenOpen));
    }
    read_stored(record).ok_or(Error::Refused(Refusal::NotWrittenOpen))
}

/// What is in a record that was written open and was checked when it came in; `None` for any other.
pub(crate) fn read_stored(record: &Record) -> Option<Opened> {
    open_body(record).map(|body| Opened { entity: record.entity.clone(), body })
}

/// Checks a record and opens it.
pub fn open(record: &Record, key: &Key) -> Result<Opened, Error> {
    if check(record).map_err(Error::Refused)? != Kind::Sealed {
        return Err(Error::ConceptIsNotSealed);
    }
    open_stored(record, key)
}

/// Opens a record that was checked when it came in, as all that a log holds were. Its key still opens nothing but
/// what was sealed for this concept, author, stamp and refs.
pub(crate) fn open_stored(record: &Record, key: &Key) -> Result<Opened, Error> {
    let (content, hash) = record.body.as_object().and_then(envelope).ok_or(Error::Refused(Refusal::NotSealed))?;
    if key.hash() != hash {
        return Err(Error::WrongKey);
    }
    let author = author_of(record).ok_or(Error::Refused(Refusal::AuthorIsNoKey))?;
    let aad = about(&record.concept, &author, record.stamp, &record.refs);
    let plain = key.cipher().decrypt(&nonce(), Payload { msg: &content, aad: &aad }).map_err(|_| Error::Unreadable)?;
    let (entity, body) = read_content(&plain).ok_or(Error::Unreadable)?;
    // With a reserved name it could pass for a record that is closed.
    if is_deep(&body) || is_reserved(&body) {
        return Err(Error::Unreadable);
    }
    Ok(Opened { entity, body })
}
