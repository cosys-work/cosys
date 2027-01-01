//! What an author signs, and whether a record is what its author signed.

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use cbor_core::Value as Cbor;
use curve25519_dalek::edwards::{CompressedEdwardsY, EdwardsPoint};
use curve25519_dalek::scalar::Scalar;
use curve25519_dalek::traits::IsIdentity;
use ed25519_dalek::Signer as _;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256, Sha512};

use crate::json::{canonical_json, is_deep};
use crate::record::{Record, Relation, MOST};
use crate::sealed::{is_reserved, Draft, Error, SEALED};

/// The record that moves a key: to its next owner, or to nobody, which redacts what it sealed.
pub const KEY_MOVE: &str = "key-move@1";
/// The record that signs a commitment, which PrismQL names by its content alone.
pub const SIGNATURE: &str = "signature@1";
/// PrismQL's commitment, stored open.
pub const COMMITMENT: &str = "commitment@1";
/// PrismQL's agreement to a commitment, stored open.
pub const ATTEST: &str = "attest@1";

/// Signs for one author. The key may be out of reach, in a keystore for one. A log that writes many records asks for
/// several signatures at once.
pub trait Signer {
    /// The author's Ed25519 public key.
    fn author(&self) -> [u8; 32];
    /// The signature, or `None` when the keystore gave none.
    fn sign(&self, message: &[u8]) -> Option<[u8; 64]>;
}

/// A signer with its key in memory. The key is wiped when it is dropped.
pub struct MemorySigner(ed25519_dalek::SigningKey);

impl MemorySigner {
    /// From a 32-byte Ed25519 secret key.
    pub fn from_secret(secret: [u8; 32]) -> Self {
        Self(ed25519_dalek::SigningKey::from_bytes(&secret))
    }
}

impl Signer for MemorySigner {
    fn author(&self) -> [u8; 32] {
        self.0.verifying_key().to_bytes()
    }
    fn sign(&self, message: &[u8]) -> Option<[u8; 64]> {
        Some(self.0.sign(message).to_bytes())
    }
}

/// What a record is, once `check` has passed it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Kind {
    /// Its entity and body are sealed.
    Sealed,
    /// It is signed and not sealed, so whoever has it can read it. It has no key, and can never be redacted.
    Plain,
    /// It moves a key.
    Move(KeyMove),
    /// It signs the commitment with this id.
    Signature { signs: String },
    /// A commitment or an attestation. It is **not signed itself**, so it counts only once a
    /// `Signature` by the same author names it.
    Open,
}

/// A step in the custody of a record's key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct KeyMove {
    /// The record whose key it is.
    pub record: String,
    /// The step this one follows: the record itself, or the move before.
    pub under: String,
    /// The next owner. `None` redacts the record.
    pub to: Option<String>,
}

/// Why a record is not what its author signed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    AuthorIsNoKey,
    StampOutOfRange,
    BodyIsTooDeep,
    EntityIsOpen,
    NotSealed,
    NotWrittenOpen,
    NotAMove,
    NotASignature,
    NotSigned,
    IdIsNotTheHash,
    AuthorDidNotSign,
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Refusal::AuthorIsNoKey => "its author is not a public key",
            Refusal::StampOutOfRange => "its stamp is out of range",
            Refusal::BodyIsTooDeep => "its body nests too deep",
            Refusal::EntityIsOpen => "its entity is not sealed",
            Refusal::NotSealed => "it is not sealed",
            Refusal::NotWrittenOpen => "it was not written open in the form for that",
            Refusal::NotAMove => "a move names one record, one step and one owner",
            Refusal::NotASignature => "a signature names one record",
            Refusal::NotSigned => "it is not signed",
            Refusal::IdIsNotTheHash => "its id is not the hash of its content",
            Refusal::AuthorDidNotSign => "its author did not sign it",
        })
    }
}

impl std::error::Error for Refusal {}

/// Whether a record is what its author signed, and what it then is. Whose key the author is, and
/// whether it may write here, is for the caller.
pub fn check(record: &Record) -> Result<Kind, Refusal> {
    let author = unhex(&record.author).ok_or(Refusal::AuthorIsNoKey)?;
    if record.stamp.abs() > MOST {
        return Err(Refusal::StampOutOfRange);
    }
    if is_deep(&record.body) {
        return Err(Refusal::BodyIsTooDeep);
    }
    if is_open(&record.concept) {
        return if record.id == open_id(record) { Ok(Kind::Open) } else { Err(Refusal::IdIsNotTheHash) };
    }
    if !record.entity.is_empty() && !is_written_open(record) {
        return Err(Refusal::EntityIsOpen);
    }
    let (kind, carried, fields) = part(record)?;
    let body = record.body.as_object().expect("a record with a signed part has an object for its body");
    if body.len() != fields {
        return Err(shape(&record.concept));
    }
    let message = message(kind_label(record), &record.concept, &author, record.stamp, &record.refs, carried);
    let signature: [u8; 64] =
        body.get(signature_name(record)).and_then(bytes_of).and_then(|b| b.try_into().ok()).ok_or(Refusal::NotSigned)?;
    if record.id != signed_id(&message, &signature) {
        return Err(Refusal::IdIsNotTheHash);
    }
    if !verify_zip215(&author, &message, &signature) {
        return Err(Refusal::AuthorDidNotSign);
    }
    Ok(kind)
}

/// Records for each thread. Starting one costs about as much as checking two.
const EACH: usize = 16;

/// Checks many records, on as many cores as there are. What it says of each is what `check` says.
pub(crate) fn check_all(records: &[&Record]) -> Vec<Result<Kind, Refusal>> {
    on_all_cores(records, |r| check(r))
}

/// Does this for each, on as many cores as there are, and gives the answers in the order asked.
pub(crate) fn on_all_cores<T: Sync, A: Send>(all: &[T], work: impl Fn(&T) -> A + Sync) -> Vec<A> {
    let cores = std::thread::available_parallelism().map_or(1, usize::from);
    let share = all.len().div_ceil(cores).max(EACH);
    if all.len() <= share {
        return all.iter().map(work).collect();
    }
    let work = &work;
    std::thread::scope(|scope| {
        let threads: Vec<_> = all.chunks(share).map(|some| scope.spawn(move || some.iter().map(work).collect::<Vec<A>>())).collect();
        threads.into_iter().flat_map(|t| t.join().unwrap_or_else(|why| std::panic::resume_unwind(why))).collect()
    })
}

pub(crate) fn is_open(concept: &str) -> bool {
    concept == COMMITMENT || concept == ATTEST
}

/// Where a record that was written open has its signature.
const SIGNED: &str = "@signed";
/// Where such a record has a body that is not an object, so that there is a place beside it for the signature.
const BARE: &str = "@body";

/// Whether a stored record is one of a kind that is written open.
pub(crate) fn is_written_open(record: &Record) -> bool {
    !is_open(&record.concept) && record.concept != KEY_MOVE && record.concept != SIGNATURE && record.body.get(SIGNED).is_some()
}

/// The body that was given, of a record written open; `None` when no such record is stored in this form.
pub(crate) fn open_body(record: &Record) -> Option<Value> {
    let mut body = record.body.as_object().filter(|_| is_written_open(record))?.clone();
    body.remove(SIGNED);
    if let Some(bare) = body.remove(BARE) {
        // An object has one form and not two, so one record never has two ids.
        return (body.is_empty() && !bare.is_object()).then_some(bare);
    }
    let body = Value::Object(body);
    (!is_reserved(&body)).then_some(body)
}

/// How the body of a record is stored that is written open, before it is signed.
pub(crate) fn stored_open(body: &Value) -> Result<Map<String, Value>, Error> {
    if is_reserved(body) || body.get(SIGNED).is_some() || body.get(BARE).is_some() {
        return Err(Error::ReservedName);
    }
    let mut stored = body.as_object().cloned().unwrap_or_else(|| Map::from_iter([(BARE.to_owned(), body.clone())]));
    stored.insert(SIGNED.to_owned(), "".into());
    Ok(stored)
}

fn signature_name(record: &Record) -> &'static str {
    if is_written_open(record) {
        SIGNED
    } else {
        "signature"
    }
}

fn shape(concept: &str) -> Refusal {
    match concept {
        KEY_MOVE => Refusal::NotAMove,
        SIGNATURE => Refusal::NotASignature,
        _ => Refusal::NotSealed,
    }
}

fn kind_label(record: &Record) -> &'static str {
    match record.concept.as_str() {
        KEY_MOVE => "penlog-move/1",
        SIGNATURE => "penlog-signature/1",
        // Another label than a sealed record's, so that neither can pass for the other.
        _ if is_written_open(record) => "penlog-open/1",
        _ => "penlog-record/1",
    }
}

/// What a record of a signed concept says it is, with its signature not looked at.
pub(crate) fn kind_of(record: &Record) -> Result<Kind, Refusal> {
    part(record).map(|(kind, _, _)| kind)
}

type Part = (Kind, Vec<Cbor<'static>>, usize);

/// What a record carries beside its open fields, and how many fields its body has once signed.
fn part(record: &Record) -> Result<Part, Refusal> {
    let refused = shape(&record.concept);
    let body = record.body.as_object().ok_or(refused)?;
    match record.concept.as_str() {
        KEY_MOVE => {
            let [a, b] = record.refs.as_slice() else { return Err(refused) };
            if a.role != "moves" || b.role != "under" {
                return Err(refused);
            }
            let to = match body.get("to") {
                Some(Value::Null) => None,
                Some(Value::String(to)) => Some(to.clone()),
                _ => return Err(refused),
            };
            let carried = Cbor::Array(to.iter().map(|to| Cbor::from(to.clone())).collect());
            Ok((Kind::Move(KeyMove { record: a.target.clone(), under: b.target.clone(), to }), vec![carried], 2))
        }
        SIGNATURE => match record.refs.as_slice() {
            [one] if one.role == "signs" => Ok((Kind::Signature { signs: one.target.clone() }, vec![], 1)),
            _ => Err(refused),
        },
        _ if is_written_open(record) => {
            let open = open_body(record).ok_or(Refusal::NotWrittenOpen)?;
            Ok((Kind::Plain, vec![Cbor::from(record.entity.clone()), Cbor::from(canonical_json(&open).into_bytes())], body.len()))
        }
        _ => {
            let (content, key) = envelope(body).ok_or(refused)?;
            Ok((Kind::Sealed, vec![Cbor::from(content), Cbor::from(key.to_vec())], 3))
        }
    }
}

pub(crate) fn author_of(record: &Record) -> Option<[u8; 32]> {
    unhex(&record.author)
}

/// The sealed content of a body, and the hash of the key that opens it.
pub(crate) fn envelope(body: &Map<String, Value>) -> Option<(Vec<u8>, [u8; 32])> {
    Some((bytes_of(body.get(SEALED)?)?, unhex(body.get("key")?.as_str()?)?))
}

/// The bytes to sign: deterministic CBOR of a label, the open fields, and what the record carries.
pub(crate) fn message(
    label: &str,
    concept: &str,
    author: &[u8; 32],
    stamp: i64,
    refs: &[Relation],
    carried: Vec<Cbor<'static>>,
) -> Vec<u8> {
    let refs = refs
        .iter()
        .map(|r| Cbor::Array(vec![Cbor::from(r.role.clone()), Cbor::from(r.target.clone())]))
        .collect();
    let mut items = vec![
        Cbor::from(label.to_owned()),
        Cbor::from(concept.to_owned()),
        Cbor::from(author.to_vec()),
        Cbor::from(stamp),
        Cbor::Array(refs),
    ];
    items.extend(carried);
    Cbor::Array(items).encode()
}

/// The id of a signed record. The signature is in it, so one id never stands for two records.
fn signed_id(message: &[u8], signature: &[u8; 64]) -> String {
    hex(&Sha256::digest(Cbor::Array(vec![Cbor::from(message.to_vec()), Cbor::from(signature.to_vec())]).encode()))
}

fn open_id(record: &Record) -> String {
    hex(&Sha256::digest(canonical_json(&Value::Object(record.content()))))
}

/// Signs a record whose body holds all but its signature, and names it.
pub(crate) fn sign(record: Record, signer: &dyn Signer) -> Result<Record, Error> {
    let record = sign_unchecked(record, signer)?;
    // Other devices refuse a whole tile for one bad signature, so a faulty signer is found out here.
    check(&record).map_err(Error::Refused)?;
    Ok(record)
}

/// Signs without looking at the signature. Whoever calls it checks the record before it goes anywhere.
pub(crate) fn sign_unchecked(mut record: Record, signer: &dyn Signer) -> Result<Record, Error> {
    let author = signer.author();
    record.author = hex(&author);
    let (_, carried, _) = part(&record).map_err(Error::Refused)?;
    let message = message(kind_label(&record), &record.concept, &author, record.stamp, &record.refs, carried);
    let signature = signer.sign(&message).ok_or(Error::NoSignature)?;
    record.id = signed_id(&message, &signature);
    let name = signature_name(&record);
    let body = record.body.as_object_mut().expect("a record with a signed part has an object for its body");
    body.insert(name.into(), STANDARD.encode(signature).into());
    Ok(record)
}

/// Signs a move of a key. Whether the signer owns the key is for the log to say.
pub fn move_key(step: &KeyMove, stamp: i64, signer: &dyn Signer) -> Result<Record, Error> {
    sign(unsigned_move(step, stamp), signer)
}

/// The same for many, on as many cores as there are.
pub(crate) fn move_keys(steps: &[KeyMove], stamp: i64, signer: &(dyn Signer + Sync)) -> Result<Vec<Record>, Error> {
    on_all_cores(steps, |step| move_key(step, stamp, signer)).into_iter().collect()
}

fn unsigned_move(step: &KeyMove, stamp: i64) -> Record {
    let to = step.to.clone().map_or(Value::Null, Value::from);
    let refs = vec![
        Relation { role: "moves".into(), target: step.record.clone() },
        Relation { role: "under".into(), target: step.under.clone() },
    ];
    unsigned(KEY_MOVE, stamp, refs, Map::from_iter([("to".to_owned(), to)]))
}

/// Names a commitment or an attestation by its content, and signs it with a record beside it. Both
/// have to be written, since the first counts only with the second.
pub fn sign_commitment(draft: &Draft, signer: &dyn Signer) -> Result<(Record, Record), Error> {
    if !is_open(&draft.concept) {
        return Err(Error::ConceptIsSealed);
    }
    let mut open = Record {
        id: String::new(),
        concept: draft.concept.clone(),
        author: hex(&signer.author()),
        stamp: draft.stamp,
        entity: draft.entity.clone(),
        refs: draft.refs.clone(),
        body: draft.body.clone(),
    };
    open.id = open_id(&open);
    check(&open).map_err(Error::Refused)?;
    let refs = vec![Relation { role: "signs".into(), target: open.id.clone() }];
    let signature = sign(unsigned(SIGNATURE, draft.stamp, refs, Map::new()), signer)?;
    Ok((open, signature))
}

pub(crate) fn unsigned(concept: &str, stamp: i64, refs: Vec<Relation>, body: Map<String, Value>) -> Record {
    Record {
        id: String::new(),
        concept: concept.to_owned(),
        author: String::new(),
        stamp,
        entity: String::new(),
        refs,
        body: Value::Object(body),
    }
}

/// Ed25519 by ZIP-215's rule: `[8][s]B = [8]R + [8][k]A`, with `s` below the order of the group and with
/// `A` and `R` taken however they are written. It is what `@noble/curves` does by default. Libraries differ
/// on odd signatures, and devices that judged one differently would hold different records.
pub fn verify_zip215(author: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    let (r, s) = signature.split_at(32);
    let r: [u8; 32] = r.try_into().expect("half of 64 bytes is 32");
    let s: [u8; 32] = s.try_into().expect("half of 64 bytes is 32");
    let Some(s) = Option::<Scalar>::from(Scalar::from_canonical_bytes(s)) else { return false };
    let Some(a) = CompressedEdwardsY(*author).decompress() else { return false };
    let Some(r_point) = CompressedEdwardsY(r).decompress() else { return false };
    let hash: [u8; 64] = Sha512::new().chain_update(r).chain_update(author).chain_update(message).finalize().into();
    let k = Scalar::from_bytes_mod_order_wide(&hash);
    let expected = EdwardsPoint::vartime_double_scalar_mul_basepoint(&k, &-a, &s);
    (expected - r_point).mul_by_cofactor().is_identity()
}

/// Bytes from base64, if the text is the one way to write them.
pub(crate) fn bytes_of(value: &Value) -> Option<Vec<u8>> {
    let text = value.as_str()?;
    let bytes = STANDARD.decode(text).ok()?;
    (STANDARD.encode(&bytes) == text).then_some(bytes)
}

pub(crate) fn base64(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

/// Bytes from lowercase hex, however many.
pub(crate) fn unhex_all(text: &str) -> Option<Vec<u8>> {
    let digit = |b: u8| match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        _ => None,
    };
    let (pairs, []) = text.as_bytes().as_chunks::<2>() else { return None };
    pairs.iter().map(|[a, b]| Some(digit(*a)? << 4 | digit(*b)?)).collect()
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    let digit = |x: u8| char::from(b"0123456789abcdef"[usize::from(x)]);
    bytes.iter().flat_map(|b| [digit(b >> 4), digit(b & 15)]).collect()
}

/// 32 bytes from 64 characters of lowercase hex.
pub(crate) fn unhex(text: &str) -> Option<[u8; 32]> {
    unhex_all(text)?.try_into().ok()
}
