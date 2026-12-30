//! A layer under the log that leaves only ciphertext on the disk. A reader of the
//! log may see a record's concept, author, stamp and refs. Someone who took the disk is no reader.
//!
//! Each entry is kept under hashes in place of its key, and its real key is sealed beside its value. What
//! still shows is how many entries there are, their sizes in steps of 64 bytes, and which keys begin alike.

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::engine::{Engine, EngineError, Entry};
use crate::sealed::Key;
use crate::signed::hex;

const BLOCK: usize = 64;
const NONCE: usize = 24;
/// Kept under its own name, which no hash can be, so that a wrong key is found out at once.
const PROOF: &str = "proof";

/// Any engine, with all it holds encrypted under one key. The key belongs in the system's keystore.
pub struct Encrypted<E> {
    under: E,
    /// Ready with its key, which half the work of a short hash goes into.
    names: Hmac<Sha256>,
    values: XChaCha20Poly1305,
}

impl<E: Engine> Encrypted<E> {
    /// Opens the store with its key, or refuses a key that is not its own. A new store takes the key given.
    pub fn open(under: E, key: &Key) -> Result<Self, EngineError> {
        let values = Zeroizing::new(hmac(key.as_bytes(), b"penlog-disk/1 values"));
        let store = Encrypted {
            under,
            names: keyed(&Zeroizing::new(hmac(key.as_bytes(), b"penlog-disk/1 names"))),
            values: XChaCha20Poly1305::new(&(*values).into()),
        };
        match store.under.read(&[PROOF.to_owned()])?.pop().flatten() {
            Some(proof) => drop(store.unseal(PROOF, &proof)?),
            None => store.under.write(&[store.seal_as(PROOF.to_owned(), "", &[])?])?,
        }
        Ok(store)
    }

    /// Each part of the key as a hash of the key up to its end. So a prefix of whole parts is a prefix of
    /// the hashes, and one id under two different beginnings does not show as the same id.
    fn name(&self, key: &str) -> String {
        let ends = key.match_indices('/').map(|(at, _)| at).chain([key.len()]);
        let parts: Vec<String> = ends.map(|end| hex(&self.names.clone().chain_update(&key.as_bytes()[..end]).finalize().into_bytes()[..16])).collect();
        parts.join("/")
    }

    fn seal(&self, key: &str, value: &[u8]) -> Result<Entry, EngineError> {
        self.seal_as(self.name(key), key, value)
    }

    fn seal_as(&self, name: String, key: &str, value: &[u8]) -> Result<Entry, EngineError> {
        let mut nonce = [0; NONCE];
        getrandom::fill(&mut nonce).map_err(|_| EngineError::Failed("the system gave no random bytes".into()))?;
        let mut plain = Zeroizing::new(Vec::with_capacity((key.len() + value.len() + 8).next_multiple_of(BLOCK)));
        for part in [key.as_bytes(), value] {
            let size = u32::try_from(part.len()).map_err(|_| EngineError::Failed("an entry is too large".into()))?;
            plain.extend(size.to_le_bytes());
            plain.extend(part);
        }
        let padded = plain.len().next_multiple_of(BLOCK);
        plain.resize(padded, 0);
        // The name is bound in, so an entry moved to another place does not open there.
        let sealed = self
            .values
            .encrypt(&XNonce::from(nonce), Payload { msg: &plain, aad: name.as_bytes() })
            .map_err(|_| EngineError::Failed("an entry is too large".into()))?;
        Ok((name, [nonce.as_slice(), &sealed].concat()))
    }

    fn unseal(&self, name: &str, sealed: &[u8]) -> Result<Entry, EngineError> {
        let (nonce, sealed) = sealed.split_first_chunk::<NONCE>().ok_or(EngineError::Unreadable)?;
        let plain = self
            .values
            .decrypt(&XNonce::from(*nonce), Payload { msg: sealed, aad: name.as_bytes() })
            .map_err(|_| EngineError::Unreadable)?;
        let mut rest = plain.as_slice();
        let mut part = || -> Option<Vec<u8>> {
            let (size, after) = rest.split_first_chunk::<4>()?;
            let (part, after) = after.split_at_checked(u32::from_le_bytes(*size) as usize)?;
            rest = after;
            Some(part.to_vec())
        };
        let key = part().and_then(|k| String::from_utf8(k).ok()).ok_or(EngineError::Unreadable)?;
        Ok((key, part().ok_or(EngineError::Unreadable)?))
    }
}

impl<E: Engine> Engine for Encrypted<E> {
    fn read(&self, keys: &[String]) -> Result<Vec<Option<Vec<u8>>>, EngineError> {
        let names: Vec<String> = keys.iter().map(|k| self.name(k)).collect();
        let held = self.under.read(&names)?;
        held.into_iter()
            .zip(names)
            .map(|(sealed, name)| sealed.map(|s| self.unseal(&name, &s).map(|(_, value)| value)).transpose())
            .collect()
    }

    /// Hashes are found by whole parts, so a prefix that ends within one reads all of the part before it.
    fn range(&self, prefix: &str) -> Result<Vec<Entry>, EngineError> {
        let whole = prefix.rfind('/').map_or(String::new(), |at| format!("{}/", self.name(&prefix[..at])));
        let mut out = Vec::new();
        for (name, sealed) in self.under.range(&whole)? {
            if name == PROOF {
                continue;
            }
            let entry = self.unseal(&name, &sealed)?;
            if entry.0.starts_with(prefix) {
                out.push(entry);
            }
        }
        out.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        Ok(out)
    }

    /// In the order of the hashes.
    fn page(&self, prefix: &str, after: Option<&str>) -> Result<Vec<Entry>, EngineError> {
        let whole = prefix.rfind('/').map_or(String::new(), |at| format!("{}/", self.name(&prefix[..at])));
        let held = self.under.page(&whole, after.map(|a| self.name(a)).as_deref())?;
        held.iter().filter(|(name, _)| name != PROOF).map(|(name, sealed)| self.unseal(name, sealed)).collect()
    }

    fn write(&self, entries: &[Entry]) -> Result<(), EngineError> {
        let sealed = entries.iter().map(|(k, v)| self.seal(k, v)).collect::<Result<Vec<_>, _>>()?;
        self.under.write(&sealed).map_err(|e| match e {
            EngineError::Held(name) => {
                let at = sealed.iter().position(|(n, _)| *n == name);
                EngineError::Held(at.map_or(name, |at| entries[at].0.clone()))
            }
            other => other,
        })
    }
}

pub(crate) fn hmac(key: &[u8; 32], text: &[u8]) -> [u8; 32] {
    keyed(key).chain_update(text).finalize().into_bytes().into()
}

fn keyed(key: &[u8; 32]) -> Hmac<Sha256> {
    <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC takes a key of any length")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::MemoryEngine;

    #[test]
    fn names_show_a_shared_beginning_and_nothing_else() {
        let e = Encrypted::open(MemoryEngine::default(), &Key::from_bytes([1; 32])).unwrap();
        let (r, l) = (e.name("r/abc"), e.name("l/abc"));
        assert_ne!(r.split('/').nth(1), l.split('/').nth(1));
        assert!(e.name("r/abc/x").starts_with(&format!("{r}/")));
        assert!(e.name("r/").starts_with(&format!("{}/", e.name("r"))));
        assert_ne!(e.name("r/"), e.name("r"));
    }
}
