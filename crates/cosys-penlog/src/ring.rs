//! The key of a mailbox, for devices that each have a key of their own. No device is told a secret by hand:
//! one that belongs makes a random key for the mailbox and leaves it there in a **hand-over**, closed to each device that
//! belongs. Once a device is out, the next to sync makes another key and hands it to the rest, and everything from then
//! on is sealed under that one. So a lost phone still opens what it could open, and nothing newer.
//!
//! A hand-over never changes and is never removed. Its keeper sees how many devices it is for and not which. Anyone may
//! leave one, so what a device seals with is only ever a key that somebody who belongs handed on, and that nobody who is
//! out was given.
//!
//! `ring.ts` in `@cosys/penlog` writes the same bytes, and `vectors/ring.json` holds both to it.

use std::collections::{BTreeMap, BTreeSet};

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use curve25519_dalek::edwards::CompressedEdwardsY;
use curve25519_dalek::MontgomeryPoint;
use sha2::{Digest, Sha256, Sha512};
use zeroize::Zeroizing;

use crate::disk::hmac;
use crate::members::Groups;
use crate::signed::{hex, unhex, verify_zip215, MemorySigner, Signer};
use crate::stolen::StolenKeys;

/// What the name of a hand-over begins with.
const HAND_OVER: &str = "r-";
const LABEL: &[u8] = b"penlog-ring/1";
/// A key that is sealed, with the mark that it is whole.
const WRAP: usize = 32 + 16;
const SIGNATURE: usize = 64;

pub(crate) fn is_hand_over(name: &str) -> bool {
    name.strip_prefix(HAND_OVER).is_some_and(|rest| unhex(rest).is_some())
}

/// Each thing that is sealed here has a key of its own, so its nonce need not differ.
fn seal(key: &[u8; 32], msg: &[u8]) -> Result<Vec<u8>, String> {
    XChaCha20Poly1305::new(key.into()).encrypt(&XNonce::from([0; 24]), Payload { msg, aad: LABEL }).map_err(|_| "it is too long to seal".into())
}
fn open(key: &[u8; 32], msg: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    XChaCha20Poly1305::new(key.into()).decrypt(&XNonce::from([0; 24]), Payload { msg, aad: LABEL }).ok().map(Zeroizing::new)
}
/// HKDF with SHA-256, one block of it. `None` when the two keys agree on nothing, as with a point of a small order.
fn wrap_key(secret: &[u8; 32], other: MontgomeryPoint, from: &[u8; 32], to: &[u8; 32]) -> Option<Zeroizing<[u8; 32]>> {
    let shared = Zeroizing::new(other.mul_clamped(*secret).to_bytes());
    if *shared == [0; 32] {
        return None;
    }
    let first = Zeroizing::new(hmac(&[0; 32], &*shared));
    Some(Zeroizing::new(hmac(&first, &[LABEL, from, to, &[1]].concat())))
}
/// The key to agree with for a device that signs with this one, if it is one that is written as it should be.
fn to_montgomery(member: &[u8; 32]) -> Option<MontgomeryPoint> {
    let point = CompressedEdwardsY(*member).decompress()?;
    (point.compress().0 == *member).then(|| point.to_montgomery())
}
fn count(n: usize) -> Result<[u8; 2], String> {
    u16::try_from(n).map(u16::to_be_bytes).map_err(|_| "a mailbox has too many keys or devices".into())
}

/// What a hand-over says, in hex.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandOver {
    pub by: String,
    pub to: Vec<String>,
    /// The first is the one to seal with. The others only open what was left before.
    pub keys: Vec<String>,
}

/// The bytes of a hand-over. `once` is 64 random bytes, never used again.
#[doc(hidden)]
pub fn write_hand_over(secret: &[u8; 32], to: &[String], keys: &[String], once: &[u8; 64]) -> Result<Vec<u8>, String> {
    let signer = MemorySigner::from_secret(*secret);
    let mut said = Zeroizing::new(signer.author().to_vec());
    for list in [to, keys] {
        said.extend(count(list.len())?);
        for x in list {
            said.extend(unhex(x).ok_or("it is not a key")?);
        }
    }
    let (mine, whole) = once.split_at(32);
    let mine = Zeroizing::new(<[u8; 32]>::try_from(mine).expect("half of 64 bytes is 32"));
    let whole = Zeroizing::new(<[u8; 32]>::try_from(whole).expect("half of 64 bytes is 32"));
    let from = MontgomeryPoint::mul_base_clamped(*mine).to_bytes();
    let mut wraps = Vec::new();
    // No device has a key that is skipped here, so nobody could open it.
    for other in to.iter().filter_map(|x| unhex(x)).filter_map(|x| to_montgomery(&x)) {
        if let Some(key) = wrap_key(&mine, other, &from, &other.to_bytes()) {
            wraps.push(seal(&key, &*whole)?);
        }
    }
    let signature = signer.sign(&[LABEL, &said].concat()).ok_or("the keystore gave no signature")?;
    let body = seal(&whole, &Zeroizing::new([&signature, said.as_slice()].concat()))?;
    Ok([from.as_slice(), &count(wraps.len())?, &wraps.concat(), &body].concat())
}

/// What a hand-over says to the device with this key, or `None` when it is not for it or says nothing that was signed.
#[doc(hidden)]
pub fn read_hand_over(secret: &[u8; 32], bytes: &[u8]) -> Option<HandOver> {
    let (from, rest) = bytes.split_first_chunk::<32>()?;
    let (n, rest) = rest.split_first_chunk::<2>()?;
    let (wraps, body) = rest.split_at_checked(usize::from(u16::from_be_bytes(*n)) * WRAP)?;
    let mut mine = Zeroizing::new([0; 32]);
    mine.copy_from_slice(&Zeroizing::new(<[u8; 64]>::from(Sha512::digest(secret)))[..32]);
    let me = MontgomeryPoint::mul_base_clamped(*mine).to_bytes();
    let key = wrap_key(&mine, MontgomeryPoint(*from), from, &me)?;
    let whole = wraps.chunks(WRAP).find_map(|wrap| open(&key, wrap))?;
    said_in(&*open(whole.as_slice().try_into().ok()?, body)?)
}

fn said_in(body: &[u8]) -> Option<HandOver> {
    let (signature, said) = body.split_first_chunk::<SIGNATURE>()?;
    let (by, mut rest) = said.split_first_chunk::<32>()?;
    let mut list = || {
        let (n, after) = rest.split_first_chunk::<2>()?;
        let (all, after) = after.split_at_checked(usize::from(u16::from_be_bytes(*n)) * 32)?;
        rest = after;
        Some(all.chunks(32).map(hex).collect::<Vec<_>>())
    };
    let (to, keys) = (list()?, list()?);
    let whole = rest.is_empty() && !keys.is_empty() && verify_zip215(by, &[LABEL, said].concat(), signature);
    whole.then(|| HandOver { by: hex(by), to, keys })
}

type Members = Box<dyn Fn() -> Option<BTreeSet<String>> + Send + Sync>;

/// One of a person's devices, and who else belongs.
pub struct Device {
    /// The Ed25519 secret key that it signs its records with.
    secret: Zeroizing<[u8; 32]>,
    members: Members,
}

impl Device {
    /// `members` gives the keys of all devices that belong now, or `None` while that is not known here. [`devices_of`] answers it
    /// from a group.
    pub fn new(secret: [u8; 32], members: impl Fn() -> Option<BTreeSet<String>> + Send + Sync + 'static) -> Device {
        Device { secret: Zeroizing::new(secret), members: Box::new(members) }
    }
}

/// Who belongs to a group now, less those whose key was reported stolen. `None` while the group is not known here.
pub fn devices_of(groups: &Groups, group: &str, stolen: Option<&StolenKeys>) -> Option<BTreeSet<String>> {
    let mut members = groups.now(group)?.members;
    members.retain(|key| !stolen.is_some_and(|stolen| stolen.has(key)));
    Some(members)
}

/// Whether a device may leave anything in the mailbox.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Standing {
    #[default]
    In,
    /// No other device has handed this one a key yet, or it does not know who belongs.
    Waits,
    /// It does not belong any more.
    Out,
}

/// The hand-overs that a device has opened, and the keys they gave it.
pub(crate) struct Ring {
    device: Device,
    me: String,
    read: BTreeMap<String, Option<HandOver>>,
}

impl Ring {
    pub fn new(device: Device) -> Ring {
        let me = hex(&MemorySigner::from_secret(*device.secret).author());
        Ring { device, me, read: BTreeMap::new() }
    }
    pub fn has(&self, name: &str) -> bool {
        self.read.contains_key(name)
    }
    pub fn learn(&mut self, name: &str, bytes: &[u8]) {
        let said = (name == name_of(bytes)).then(|| read_hand_over(&self.device.secret, bytes)).flatten();
        self.read.insert(name.to_owned(), said);
    }
    fn opened(&self) -> impl Iterator<Item = &HandOver> {
        self.read.values().flatten()
    }
    /// Every key that was handed to this device, in hex.
    pub fn keys(&self) -> BTreeSet<&String> {
        self.opened().flat_map(|x| &x.keys).collect()
    }
    /// Who belongs now, or what to say of this device when it may leave nothing.
    pub fn standing(&self) -> Result<BTreeSet<String>, Standing> {
        let now = (self.device.members)().ok_or(Standing::Waits)?;
        if now.contains(&self.me) { Ok(now) } else { Err(Standing::Out) }
    }

    /// The key to seal with from now on, and the hand-over to leave first when some device that belongs still lacks it, or
    /// one of the older keys.
    pub fn to_use(&self, members: &BTreeSet<String>) -> Result<(String, Option<(String, Vec<u8>)>), String> {
        let older: BTreeSet<&String> = self.opened().flat_map(|x| &x.keys[1..]).collect();
        // One that somebody who is out made, or was given by whoever did not know it yet.
        let belong = |x: &HandOver| members.contains(&x.by) && x.to.iter().all(|to| members.contains(to));
        let spread: BTreeSet<&String> = self.opened().filter(|x| !belong(x)).flat_map(|x| &x.keys).collect();
        let key = self.opened().filter(|x| belong(x)).map(|x| &x.keys[0]).filter(|key| !older.contains(key) && !spread.contains(key)).min();
        let held = self.keys();
        let has_all = |member: &String| held.iter().all(|key| self.opened().any(|x| x.to.contains(member) && x.keys.contains(key)));
        if let Some(key) = key.filter(|_| members.iter().all(has_all)) {
            return Ok((key.clone(), None));
        }
        let random = || "the system gave no random bytes".to_owned();
        let to_use = match key {
            Some(key) => key.clone(),
            None => {
                let mut new = Zeroizing::new([0; 32]);
                getrandom::fill(&mut *new).map_err(|_| random())?;
                hex(&*new)
            }
        };
        let mut once = Zeroizing::new([0; 64]);
        getrandom::fill(&mut *once).map_err(|_| random())?;
        let to: Vec<String> = members.iter().cloned().collect();
        let rest = held.into_iter().filter(|key| **key != to_use);
        let keys: Vec<String> = std::iter::once(&to_use).chain(rest).cloned().collect();
        let bytes = write_hand_over(&self.device.secret, &to, &keys, &once)?;
        Ok((to_use, Some((name_of(&bytes), bytes))))
    }
}

fn name_of(bytes: &[u8]) -> String {
    format!("{HAND_OVER}{}", hex(&Sha256::digest(bytes)))
}
