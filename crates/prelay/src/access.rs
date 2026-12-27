//! The relay's access check (ADR-15 §9 step 3, amended 2026-09-27).
//!
//! The founder's rule: *"Only the app itself can use the relay(s). Don't maintain ids of
//! registered installs."* So the relay keeps no list of endpoints and asks nobody. Each
//! connection presents a token the app derived for its own endpoint id, and the relay checks it
//! against a small set of **release keys** it was configured with:
//!
//! ```text
//! token = "v1." kid "." hex(HMAC-SHA256(key[kid], "tapp-relay-access/v1\n" endpoint_id "\n" kid))
//! ```
//!
//! `endpoint_id` is the lowercase hex iroh prints, and it is the id the relay's own handshake has
//! already authenticated (the client signed with that endpoint's secret key before this runs).
//! So a token is worth nothing to anybody who does not also hold that endpoint's secret: it
//! cannot be lifted off one phone and used from another. The same derivation is in
//! `packages/peer/src/relay-access.ts`, and both files test the same vector.
//!
//! **What this is not**: proof that the caller is an unmodified copy of the app. The release key
//! is compiled into the APK, and anyone who takes the APK apart can mint tokens until that key
//! is retired. The amendment says so in those words; the lever is rotating `kid` per release,
//! which costs an install on a retired release its direct path and nothing else (the mailbox
//! still delivers).
//!
//! **The relay pass** (2026-09-27) is the stronger check behind a flag: a `p1.` token this relay
//! mints itself after it has decrypted and verified the phone's Play Integrity verdict
//! (`crate::integrity`, `crate::http`), and checks here on every connection. `AppOnly` routes a
//! token by its prefix and refuses a kind the relay's `accept` setting does not take.

use std::collections::BTreeMap;

use iroh_relay::server::{Access, AccessControl, ClientRequest};
use ring::hmac;

/// The only token version this relay understands.
pub const VERSION: &str = "v1";

/// The domain-separation prefix of the MAC input. A change here is a new `VERSION`.
const CONTEXT: &str = "tapp-relay-access/v1";

/// A release key's name: short, lowercase, and safe in an HTTP header and a TOML file.
pub fn valid_kid(kid: &str) -> bool {
    (1..=16).contains(&kid.len())
        && kid.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn message(endpoint_id: &str, kid: &str) -> Vec<u8> {
    format!("{CONTEXT}\n{endpoint_id}\n{kid}").into_bytes()
}

fn decode_hex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
        .collect()
}

/// Why a connection was refused. Logged as a word, never with the token or the key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// No `Authorization: Bearer` header and no `?token=`.
    Missing,
    /// Not `v1.<kid>.<64 hex>`.
    Malformed,
    /// A `kid` this relay does not hold, including one that has been retired.
    UnknownKey,
    /// The MAC does not verify for this endpoint id under that key.
    BadMac,
    /// A well-formed token of a kind this relay's `accept` setting does not take (a pass on a
    /// `derived-token` relay, a derived token on a `play-integrity` one).
    NotAccepted,
    /// A pass whose `expiresAt` is behind the relay's clock by more than the skew.
    Expired,
    /// A pass that claims to last longer than this relay allows any pass to.
    TooLong,
    /// The pass's signature does not verify for this endpoint id under that key.
    BadSignature,
}

impl Refusal {
    pub fn as_str(self) -> &'static str {
        match self {
            Refusal::Missing => "missing",
            Refusal::Malformed => "malformed",
            Refusal::UnknownKey => "unknown-key",
            Refusal::BadMac => "bad-mac",
            Refusal::NotAccepted => "not-accepted",
            Refusal::Expired => "expired",
            Refusal::TooLong => "too-long",
            Refusal::BadSignature => "bad-signature",
        }
    }
}

/// The release keys, by `kid`.
pub struct ReleaseKeys(BTreeMap<String, hmac::Key>);

impl std::fmt::Debug for ReleaseKeys {
    // Names only. A key is never printed, including by `{:?}` in a panic.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list().entries(self.0.keys()).finish()
    }
}

impl ReleaseKeys {
    /// Parses `kid=hex` entries separated by commas, whitespace or newlines. `#` starts a comment
    /// line in a keys file. Every key is exactly 32 bytes.
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut keys = BTreeMap::new();
        for line in text.lines() {
            let line = line.trim();
            if line.starts_with('#') {
                continue;
            }
            for entry in line.split(|c: char| c == ',' || c.is_whitespace()).filter(|e| !e.is_empty()) {
                let (kid, hex) = entry
                    .split_once('=')
                    .ok_or_else(|| "a release key is written kid=<64 hex>".to_string())?;
                if !valid_kid(kid) {
                    return Err(format!("{kid:?} is not a key name: 1 to 16 of a-z, 0-9 and -"));
                }
                let bytes = decode_hex(hex)
                    .filter(|bytes| bytes.len() == 32)
                    .ok_or_else(|| format!("the key named {kid} is not 64 hex characters"))?;
                if keys.insert(kid.to_string(), hmac::Key::new(hmac::HMAC_SHA256, &bytes)).is_some() {
                    return Err(format!("the key name {kid} appears twice"));
                }
            }
        }
        if keys.is_empty() {
            return Err("no release keys: a gated relay with none would refuse every phone".into());
        }
        Ok(Self(keys))
    }

    pub fn kids(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    /// Checks one token for one endpoint id. Constant-time in the MAC.
    pub fn check(&self, endpoint_id: &str, token: Option<&str>) -> Result<(), Refusal> {
        let token = token.ok_or(Refusal::Missing)?;
        let mut parts = token.splitn(3, '.');
        let (Some(version), Some(kid), Some(mac)) = (parts.next(), parts.next(), parts.next()) else {
            return Err(Refusal::Malformed);
        };
        if version != VERSION || !valid_kid(kid) || mac.len() != 64 {
            return Err(Refusal::Malformed);
        }
        let mac = decode_hex(mac).ok_or(Refusal::Malformed)?;
        let key = self.0.get(kid).ok_or(Refusal::UnknownKey)?;
        hmac::verify(key, &message(endpoint_id, kid), &mac).map_err(|_| Refusal::BadMac)
    }

    /// The token for an endpoint id, as the app derives it. For tests and for the operator's
    /// `--mint` check; the relay itself only verifies.
    pub fn mint(&self, kid: &str, endpoint_id: &str) -> Option<String> {
        let key = self.0.get(kid)?;
        let tag = hmac::sign(key, &message(endpoint_id, kid));
        let hex: String = tag.as_ref().iter().map(|b| format!("{b:02x}")).collect();
        Some(format!("{VERSION}.{kid}.{hex}"))
    }
}

// ── The relay pass: Play Integrity behind a flag (ADR-15 §9 step 3, 2026-09-27) ─────────────
//
// Founder: "Relay checks it, no Google call." The relay issues a nonce (`nonce`), decrypts and
// verifies the phone's Classic Play Integrity token itself (`crate::integrity`), and answers with
// a pass it verifies again on every connection:
//
// pass  = "p1." kid "." expires_at "." hex(HMAC-SHA256(key[kid], "tapp-relay-pass/p1\n" endpoint_id "\n" kid "\n" expires_at))
// nonce = base64url(issued_at (8 bytes BE) || random (17) || HMAC-SHA256(key[kid], "tapp-relay-nonce/v1\n" endpoint_id "\n" issued_at "\n" hex(random)))
//
// The relay both mints and verifies, so an HMAC is enough, and nothing is stored: a pass and a
// nonce are both checked by recomputing a MAC over the endpoint id the handshake (or the request)
// names. `expires_at` and `issued_at` are Unix seconds.

/// The pass's version prefix.
pub const PASS_VERSION: &str = "p1";
const PASS_CONTEXT: &str = "tapp-relay-pass/p1";
const NONCE_CONTEXT: &str = "tapp-relay-nonce/v1";
/// The nonce's random part; with the 8-byte time and the 32-byte MAC, 57 bytes, 76 base64 characters.
pub const NONCE_RANDOM_BYTES: usize = 17;
const NONCE_BYTES: usize = 8 + NONCE_RANDOM_BYTES + 32;

/// How a pass is timed. Both are tunables in `[access]` (`config.rs`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PassTiming {
    /// Seconds a pass may be past its expiry and still be taken, for a clock that stepped.
    pub clock_skew_secs: u64,
    /// The longest a pass may claim to last, from now. A pass this relay minted never claims more
    /// than `pass_lifetime_secs`; this bounds what a leaked pass key buys.
    pub max_lifetime_secs: u64,
}

impl Default for PassTiming {
    fn default() -> Self {
        Self { clock_skew_secs: 60, max_lifetime_secs: 7 * 24 * 60 * 60 }
    }
}

/// The relay's pass keys, secrets, by `kid`. The **first** line of the keys file is the current
/// key, which mints; every key verifies, so a rotation keeps the previous key for a day.
#[derive(Clone)]
pub struct PassKeys {
    current: String,
    keys: BTreeMap<String, hmac::Key>,
}

impl std::fmt::Debug for PassKeys {
    // Names only. A key is never printed, including by `{:?}` in a panic.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list().entries(self.keys.keys()).finish()
    }
}

/// Why a nonce was not accepted. Logged as a word.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NonceRefusal {
    Malformed,
    BadMac,
    Stale,
}

impl NonceRefusal {
    pub fn as_str(self) -> &'static str {
        match self {
            NonceRefusal::Malformed => "nonce-malformed",
            NonceRefusal::BadMac => "nonce-mac",
            NonceRefusal::Stale => "nonce-stale",
        }
    }
}

impl PassKeys {
    /// Parses `kid=<64 hex>` entries, the same layout as `ReleaseKeys::parse`; the first is current.
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut keys = BTreeMap::new();
        let mut current = None;
        for line in text.lines() {
            let line = line.trim();
            if line.starts_with('#') {
                continue;
            }
            for entry in line.split(|c: char| c == ',' || c.is_whitespace()).filter(|e| !e.is_empty()) {
                let (kid, hex) =
                    entry.split_once('=').ok_or_else(|| "a pass key is written kid=<64 hex>".to_string())?;
                if !valid_kid(kid) {
                    return Err(format!("{kid:?} is not a key name: 1 to 16 of a-z, 0-9 and -"));
                }
                let bytes = decode_hex(hex)
                    .filter(|bytes| bytes.len() == 32)
                    .ok_or_else(|| format!("the pass key named {kid} is not 64 hex characters"))?;
                if keys.insert(kid.to_string(), hmac::Key::new(hmac::HMAC_SHA256, &bytes)).is_some() {
                    return Err(format!("the pass key name {kid} appears twice"));
                }
                current.get_or_insert_with(|| kid.to_string());
            }
        }
        let current =
            current.ok_or("no pass keys: a relay accepting passes with none would refuse every phone")?;
        Ok(Self { current, keys })
    }

    pub fn kids(&self) -> impl Iterator<Item = &str> {
        self.keys.keys().map(String::as_str)
    }

    pub fn current(&self) -> &str {
        &self.current
    }

    fn pass_message(endpoint_id: &str, kid: &str, expires_at: u64) -> String {
        format!("{PASS_CONTEXT}\n{endpoint_id}\n{kid}\n{expires_at}")
    }

    /// A pass for one endpoint id, under the current key.
    pub fn mint(&self, endpoint_id: &str, expires_at: u64) -> String {
        let key = &self.keys[&self.current];
        let tag = hmac::sign(key, Self::pass_message(endpoint_id, &self.current, expires_at).as_bytes());
        format!("{PASS_VERSION}.{}.{expires_at}.{}", self.current, hex(tag.as_ref()))
    }

    /// Checks one pass for one endpoint id at `now` (Unix seconds). Constant-time in the MAC.
    pub fn check(&self, endpoint_id: &str, pass: &str, now: u64, timing: PassTiming) -> Result<(), Refusal> {
        let mut parts = pass.splitn(4, '.');
        let (Some(version), Some(kid), Some(expires), Some(mac)) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(Refusal::Malformed);
        };
        let numeric = !expires.is_empty() && expires.len() <= 12 && expires.bytes().all(|b| b.is_ascii_digit());
        if version != PASS_VERSION || !valid_kid(kid) || !numeric || mac.len() != 64 {
            return Err(Refusal::Malformed);
        }
        let expires_at: u64 = expires.parse().map_err(|_| Refusal::Malformed)?;
        let mac = decode_hex(mac).ok_or(Refusal::Malformed)?;
        let key = self.keys.get(kid).ok_or(Refusal::UnknownKey)?;
        if expires_at.saturating_add(timing.clock_skew_secs) < now {
            return Err(Refusal::Expired);
        }
        if expires_at > now.saturating_add(timing.max_lifetime_secs) {
            return Err(Refusal::TooLong);
        }
        hmac::verify(key, Self::pass_message(endpoint_id, kid, expires_at).as_bytes(), &mac)
            .map_err(|_| Refusal::BadSignature)
    }

    fn nonce_message(endpoint_id: &str, issued_at: u64, random: &[u8]) -> String {
        format!("{NONCE_CONTEXT}\n{endpoint_id}\n{issued_at}\n{}", hex(random))
    }

    /// A nonce for one endpoint id, issued at `now`, with 17 bytes of fresh randomness: 57 bytes
    /// in all, a multiple of three, so its base64 is 76 characters with no padding to disagree on.
    pub fn nonce(&self, endpoint_id: &str, now: u64, random: [u8; NONCE_RANDOM_BYTES]) -> String {
        let tag = hmac::sign(&self.keys[&self.current], Self::nonce_message(endpoint_id, now, &random).as_bytes());
        let mut bytes = Vec::with_capacity(NONCE_BYTES);
        bytes.extend_from_slice(&now.to_be_bytes());
        bytes.extend_from_slice(&random);
        bytes.extend_from_slice(tag.as_ref());
        crate::integrity::base64url_encode(&bytes)
    }

    /// Checks that a nonce was issued by this relay, for this endpoint id, within `validity_secs`
    /// and no more than `skew_secs` in the future (`pass_clock_skew_secs`).
    /// Stateless: a nonce is accepted as often as it is presented within its validity, which is
    /// safe because what it buys is a pass for the same endpoint id (ADR-15 says why).
    pub fn check_nonce(
        &self,
        endpoint_id: &str,
        nonce: &str,
        now: u64,
        validity_secs: u64,
        skew_secs: u64,
    ) -> Result<(), NonceRefusal> {
        let bytes = crate::integrity::base64url_decode(nonce).ok_or(NonceRefusal::Malformed)?;
        if bytes.len() != NONCE_BYTES {
            return Err(NonceRefusal::Malformed);
        }
        let issued_at = u64::from_be_bytes(bytes[..8].try_into().expect("8 bytes"));
        let (random, mac) = (&bytes[8..8 + NONCE_RANDOM_BYTES], &bytes[8 + NONCE_RANDOM_BYTES..]);
        let message = Self::nonce_message(endpoint_id, issued_at, random);
        if !self.keys.values().any(|key| hmac::verify(key, message.as_bytes(), mac).is_ok()) {
            return Err(NonceRefusal::BadMac);
        }
        if issued_at > now.saturating_add(skew_secs) || now.saturating_sub(issued_at) > validity_secs {
            return Err(NonceRefusal::Stale);
        }
        Ok(())
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The relay's `AccessControl`: a token for this endpoint of a kind the relay accepts, or no
/// relay. Which kinds is the `accept` flag (`config.rs`): `derived-token` holds release keys
/// only, `play-integrity` pass keys only, `both` either. A token is routed by its prefix.
#[derive(Debug)]
pub struct AppOnly {
    derived: Option<ReleaseKeys>,
    passes: Option<PassKeys>,
    timing: PassTiming,
}

impl AppOnly {
    /// The derived token alone: the default, and what this relay was before passes existed.
    pub fn new(keys: ReleaseKeys) -> Self {
        Self { derived: Some(keys), passes: None, timing: PassTiming::default() }
    }

    /// Any combination. A kind given `None` is refused as `not-accepted`.
    pub fn with(derived: Option<ReleaseKeys>, passes: Option<PassKeys>, timing: PassTiming) -> Self {
        Self { derived, passes, timing }
    }

    /// One token for one endpoint id at `now` (Unix seconds).
    pub fn check(&self, endpoint_id: &str, token: Option<&str>, now: u64) -> Result<(), Refusal> {
        let token = token.ok_or(Refusal::Missing)?;
        if token.starts_with("p1.") {
            let passes = self.passes.as_ref().ok_or(Refusal::NotAccepted)?;
            passes.check(endpoint_id, token, now, self.timing)
        } else if token.starts_with("v1.") {
            let derived = self.derived.as_ref().ok_or(Refusal::NotAccepted)?;
            derived.check(endpoint_id, Some(token))
        } else {
            Err(Refusal::Malformed)
        }
    }
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl AccessControl for AppOnly {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        let endpoint_id = request.endpoint_id().to_string();
        match self.check(&endpoint_id, request.auth_token().as_deref(), unix_now()) {
            Ok(()) => Access::Allow,
            Err(refusal) => {
                // The reason goes to the operator's log as one word. The client is told nothing
                // more than "denied": a stranger learns no key names and no format.
                tracing::debug!(reason = refusal.as_str(), "relay access refused");
                Access::Deny { reason: None }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shared vector. `packages/peer/src/relay-access.test.ts` asserts the same token.
    const KEY_HEX: &str = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";
    const ENDPOINT: &str = "abababababababababababababababababababababababababababababababab";
    const TOKEN: &str = "v1.r1.dec06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2";

    fn keys() -> ReleaseKeys {
        ReleaseKeys::parse(&format!("r1={KEY_HEX}")).expect("parses")
    }

    #[test]
    fn the_shared_vector_mints_and_verifies() {
        assert_eq!(keys().mint("r1", ENDPOINT).as_deref(), Some(TOKEN));
        assert_eq!(keys().check(ENDPOINT, Some(TOKEN)), Ok(()));
    }

    #[test]
    fn a_token_for_one_endpoint_does_not_admit_another() {
        let other = "cd".repeat(32);
        assert_eq!(keys().check(&other, Some(TOKEN)), Err(Refusal::BadMac));
    }

    #[test]
    fn every_other_shape_is_refused_without_a_panic() {
        let k = keys();
        assert_eq!(k.check(ENDPOINT, None), Err(Refusal::Missing));
        for bad in [
            "",
            "v1",
            "v1.r1",
            "v2.r1.dec06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2",
            "v1.R1.dec06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2",
            "v1.r1.dec0",
            "v1.r1.zzc06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2",
            "v1.r1.dec06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58ba2.x",
            "v1.r1.ééc06698cbbe702619d4b02917816e73024f29ba07a6dd4d966467e608b58b",
        ] {
            assert_eq!(k.check(ENDPOINT, Some(bad)), Err(Refusal::Malformed), "{bad:?}");
        }
        let retired = TOKEN.replace("v1.r1.", "v1.r0.");
        assert_eq!(k.check(ENDPOINT, Some(&retired)), Err(Refusal::UnknownKey));
        let flipped = format!("{}0", &TOKEN[..TOKEN.len() - 1]);
        assert_eq!(k.check(ENDPOINT, Some(&flipped)), Err(Refusal::BadMac));
    }

    #[test]
    fn two_release_keys_are_both_accepted_until_one_is_retired() {
        let both = ReleaseKeys::parse(&format!("# current and previous\nr1={KEY_HEX}, r2={}\n", "11".repeat(32)))
            .expect("parses");
        assert_eq!(both.kids().collect::<Vec<_>>(), ["r1", "r2"]);
        let newer = both.mint("r2", ENDPOINT).expect("mints");
        assert_eq!(both.check(ENDPOINT, Some(TOKEN)), Ok(()));
        assert_eq!(both.check(ENDPOINT, Some(&newer)), Ok(()));
        let only_r2 = ReleaseKeys::parse(&format!("r2={}", "11".repeat(32))).expect("parses");
        assert_eq!(only_r2.check(ENDPOINT, Some(TOKEN)), Err(Refusal::UnknownKey));
    }

    #[test]
    fn a_keys_file_that_would_lock_everyone_out_does_not_load() {
        assert!(ReleaseKeys::parse("").is_err());
        assert!(ReleaseKeys::parse("# nothing\n").is_err());
        assert!(ReleaseKeys::parse("r1=00").is_err());
        assert!(ReleaseKeys::parse(&format!("R1={KEY_HEX}")).is_err());
        assert!(ReleaseKeys::parse(&format!("r1={KEY_HEX},r1={KEY_HEX}")).is_err());
        assert!(ReleaseKeys::parse(KEY_HEX).is_err());
    }

    #[test]
    fn a_key_is_never_printed() {
        let printed = format!("{:?}", keys());
        assert_eq!(printed, "[\"r1\"]");
        assert!(!printed.contains("0001"));
    }

    // ── The relay pass and the nonce.
    const PASS_KEYS: &str = "k2=2222222222222222222222222222222222222222222222222222222222222222\nk1=1111111111111111111111111111111111111111111111111111111111111111";
    const NOW: u64 = 1_790_000_000;

    fn passes() -> PassKeys {
        PassKeys::parse(PASS_KEYS).expect("parses")
    }

    fn relay(accept_derived: bool, accept_passes: bool) -> AppOnly {
        AppOnly::with(accept_derived.then(keys), accept_passes.then(passes), PassTiming::default())
    }

    #[test]
    fn a_pass_verifies_for_its_endpoint_only_and_its_expiry_is_signed() {
        let t = PassTiming::default();
        let pass = passes().mint(ENDPOINT, NOW + 86_400);
        assert!(pass.starts_with("p1.k2."), "the first key in the file mints: {pass}");
        assert_eq!(passes().check(ENDPOINT, &pass, NOW, t), Ok(()));
        assert_eq!(passes().check(&"cd".repeat(32), &pass, NOW, t), Err(Refusal::BadSignature));
        let later = pass.replace(&format!(".{}.", NOW + 86_400), &format!(".{}.", NOW + 86_401));
        assert_eq!(passes().check(ENDPOINT, &later, NOW, t), Err(Refusal::BadSignature));
        let only_k1 = PassKeys::parse("k1=1111111111111111111111111111111111111111111111111111111111111111").unwrap();
        assert_eq!(only_k1.check(ENDPOINT, &pass, NOW, t), Err(Refusal::UnknownKey), "a retired kid");
        let by_k1 = only_k1.mint(ENDPOINT, NOW + 60);
        assert_eq!(passes().check(ENDPOINT, &by_k1, NOW, t), Ok(()), "the previous key still verifies");
    }

    #[test]
    fn a_pass_is_taken_until_it_expires_plus_the_skew_and_not_after() {
        let t = PassTiming { clock_skew_secs: 60, max_lifetime_secs: 7 * 86_400 };
        let pass = passes().mint(ENDPOINT, NOW);
        assert_eq!(passes().check(ENDPOINT, &pass, NOW + 60, t), Ok(()));
        assert_eq!(passes().check(ENDPOINT, &pass, NOW + 61, t), Err(Refusal::Expired));
        let long = passes().mint(ENDPOINT, NOW + 8 * 86_400);
        assert_eq!(passes().check(ENDPOINT, &long, NOW, t), Err(Refusal::TooLong));
    }

    #[test]
    fn a_malformed_pass_is_refused_without_a_panic() {
        let t = PassTiming::default();
        let good = passes().mint(ENDPOINT, NOW);
        let mac = good.rsplit('.').next().unwrap().to_string();
        for bad in [
            "p1".to_string(),
            "p1.k2.1790000000".to_string(),
            format!("p1.K2.1790000000.{mac}"),
            format!("p1.k2.soon.{mac}"),
            "p1.k2.1790000000.c07b".to_string(),
            format!("p1.k2.-1.{mac}"),
            format!("p1.k2.99999999999999999999.{mac}"),
        ] {
            assert_eq!(passes().check(ENDPOINT, &bad, NOW, t), Err(Refusal::Malformed), "{bad:?}");
        }
    }

    #[test]
    fn a_nonce_is_bound_to_its_endpoint_and_its_time() {
        let k = passes();
        let nonce = k.nonce(ENDPOINT, NOW, [7u8; NONCE_RANDOM_BYTES]);
        assert_eq!(nonce.len(), 76, "57 bytes, no padding; Play Integrity takes 16 to 500 characters");
        assert!(nonce.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
        assert_eq!(k.check_nonce(ENDPOINT, &nonce, NOW + 599, 600, 60), Ok(()));
        assert_eq!(k.check_nonce(ENDPOINT, &nonce, NOW + 601, 600, 60), Err(NonceRefusal::Stale));
        assert_eq!(k.check_nonce(ENDPOINT, &nonce, NOW - 60, 600, 60), Ok(()), "issued within the skew ahead");
        assert_eq!(k.check_nonce(ENDPOINT, &nonce, NOW - 61, 600, 60), Err(NonceRefusal::Stale));
        assert_eq!(k.check_nonce(ENDPOINT, &nonce, NOW - 61, 600, 120), Ok(()), "the skew is the tunable");
        assert_eq!(k.check_nonce(&"cd".repeat(32), &nonce, NOW, 600, 60), Err(NonceRefusal::BadMac));
        let mut forged = crate::integrity::base64url_decode(&nonce).unwrap();
        forged[7] ^= 1;
        let forged = crate::integrity::base64url_encode(&forged);
        assert_eq!(k.check_nonce(ENDPOINT, &forged, NOW, 600, 60), Err(NonceRefusal::BadMac), "the time is signed");
        assert_eq!(k.check_nonce(ENDPOINT, "short", NOW, 600, 60), Err(NonceRefusal::Malformed));
        assert_eq!(k.check_nonce(ENDPOINT, "!!!!", NOW, 600, 60), Err(NonceRefusal::Malformed));
        assert_eq!(k.check_nonce(ENDPOINT, &format!("{nonce}="), NOW, 600, 60), Err(NonceRefusal::Malformed));
        let other = PassKeys::parse(&format!("k9={}", "99".repeat(32))).unwrap();
        assert_eq!(other.check_nonce(ENDPOINT, &nonce, NOW, 600, 60), Err(NonceRefusal::BadMac));
    }

    #[test]
    fn the_accept_flag_routes_each_kind_and_refuses_the_other() {
        let pass = passes().mint(ENDPOINT, NOW + 3_600);
        let derived_only = relay(true, false);
        assert_eq!(derived_only.check(ENDPOINT, Some(TOKEN), NOW), Ok(()));
        assert_eq!(derived_only.check(ENDPOINT, Some(&pass), NOW), Err(Refusal::NotAccepted));

        let passes_only = relay(false, true);
        assert_eq!(passes_only.check(ENDPOINT, Some(&pass), NOW), Ok(()));
        assert_eq!(passes_only.check(ENDPOINT, Some(TOKEN), NOW), Err(Refusal::NotAccepted));

        let both = relay(true, true);
        assert_eq!(both.check(ENDPOINT, Some(&pass), NOW), Ok(()));
        assert_eq!(both.check(ENDPOINT, Some(TOKEN), NOW), Ok(()));
        assert_eq!(both.check(ENDPOINT, None, NOW), Err(Refusal::Missing));
        assert_eq!(both.check(ENDPOINT, Some("x1.k1.0.00"), NOW), Err(Refusal::Malformed));
        assert_eq!(AppOnly::new(keys()).check(ENDPOINT, Some(&pass), NOW), Err(Refusal::NotAccepted));
    }

    #[test]
    fn a_pass_keys_file_that_would_lock_everyone_out_does_not_load() {
        assert!(PassKeys::parse("").is_err());
        assert!(PassKeys::parse("k1=00").is_err());
        assert!(PassKeys::parse(&format!("k1={0},k1={0}", "11".repeat(32))).is_err());
        assert_eq!(format!("{:?}", passes()), "[\"k1\", \"k2\"]");
        assert!(!format!("{:?}", passes()).contains("1111"));
    }
}
