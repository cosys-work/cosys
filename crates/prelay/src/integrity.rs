//! Play Integrity, checked by the relay itself (ADR-15 §9 step 3, amended 2026-09-27).
//!
//! Founder: *"Relay checks it, no Google call."* The phone asks Google Play for a **Classic API**
//! integrity token over a nonce this relay issued. The Play Console is set to **self-managed
//! response encryption**, so the token is a JWE this relay can open with the decryption key the
//! Console gave out, wrapping a JWS it verifies with the Console's verification key. Nothing here
//! makes a network call:
//!
//! ```text
//! JWE compact: header . encrypted key . iv . ciphertext . tag   (alg A256KW, enc A256GCM)
//! JWS compact: header . payload . signature                     (alg ES256)
//! ```
//!
//! `judge` then holds the verdict to the same tunable thresholds the provisioning service used to:
//! the package, the nonce, Google's timestamp, app recognition, the device level, licensing and
//! the signing certificates.

use aes::cipher::{generic_array::GenericArray, BlockDecrypt, KeyInit};
use ring::{aead, signature};
use serde::Deserialize;

// ── base64: url-safe without padding (JOSE, the nonce), standard with padding (the Console keys) ──
//
// Both decoders are strict, so one byte string has exactly one accepted spelling: a character from
// the other alphabet, a stray or missing `=`, or non-zero bits after the last byte is refused
// (security review of 2026-09-27). A MAC or a signature over one spelling cannot be re-presented as
// another.

const B64URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn base64url_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..=chunk.len() {
            out.push(B64URL[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn decode_strict(text: &str, url: bool) -> Option<Vec<u8>> {
    let body = if url {
        if text.contains('=') {
            return None;
        }
        text
    } else {
        // Standard base64 as the Play Console writes it: padded to a multiple of four.
        if text.len() % 4 != 0 {
            return None;
        }
        let body = text.trim_end_matches('=');
        if text.len() - body.len() > 2 {
            return None;
        }
        body
    };
    if body.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(body.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in body.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' if url => 62,
            b'_' if url => 63,
            b'+' if !url => 62,
            b'/' if !url => 63,
            _ => return None,
        };
        acc = acc << 6 | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    // Whatever is left over must be zero bits, or two spellings would decode to one value.
    (acc == 0).then_some(out)
}

/// base64url without padding, strictly: the JOSE segments and the relay's nonce.
pub fn base64url_decode(text: &str) -> Option<Vec<u8>> {
    decode_strict(text, true)
}

/// Standard base64 with padding, strictly: the two keys as the Play Console downloads them.
pub fn base64_std_decode(text: &str) -> Option<Vec<u8>> {
    decode_strict(text, false)
}

// ── The keys the Play Console gives out ─────────────────────────────────────────────────────

/// The DER prefix of a P-256 `SubjectPublicKeyInfo`; the uncompressed point follows it.
const P256_SPKI_PREFIX: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48,
    0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// The response decryption key (a secret) and verification key (public), both as the Play
/// Console downloads them: base64 text. Parsed and checked at start-up, never printed.
pub struct IntegrityKeys {
    decryption: [u8; 32],
    verification: Vec<u8>,
}

impl std::fmt::Debug for IntegrityKeys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("IntegrityKeys(..)")
    }
}

impl IntegrityKeys {
    pub fn parse(decryption_b64: &str, verification_b64: &str) -> Result<Self, String> {
        let decryption: [u8; 32] = base64_std_decode(decryption_b64.trim())
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or("the Play Integrity decryption key is not 32 bytes of standard base64 (an AES-256 key)")?;
        let spki = base64_std_decode(verification_b64.trim())
            .ok_or("the Play Integrity verification key is not standard base64")?;
        if spki.len() != 91 || spki[..26] != P256_SPKI_PREFIX || spki[26] != 0x04 {
            return Err("the Play Integrity verification key is not a P-256 public key (DER SubjectPublicKeyInfo)".into());
        }
        Ok(Self { decryption, verification: spki[26..].to_vec() })
    }

    /// Opens a token: JWE to JWS to verified payload bytes. `None` for anything that does not open.
    pub fn open(&self, token: &str) -> Result<Vec<u8>, &'static str> {
        let jws = self.decrypt(token)?;
        self.verify(&jws)
    }

    fn decrypt(&self, token: &str) -> Result<String, &'static str> {
        let parts: Vec<&str> = token.trim().split('.').collect();
        let [header_b64, key_b64, iv_b64, ciphertext_b64, tag_b64] = parts[..] else {
            return Err("jwe-shape");
        };
        let header: JoseHeader = parse_json(header_b64).ok_or("jwe-header")?;
        if header.alg != "A256KW" || header.enc.as_deref() != Some("A256GCM") {
            return Err("jwe-alg");
        }
        let wrapped = base64url_decode(key_b64).ok_or("jwe-shape")?;
        let cek = aes_key_unwrap(&self.decryption, &wrapped).ok_or("jwe-key")?;
        let iv: [u8; 12] = base64url_decode(iv_b64).and_then(|v| v.try_into().ok()).ok_or("jwe-shape")?;
        let mut sealed = base64url_decode(ciphertext_b64).ok_or("jwe-shape")?;
        sealed.extend(base64url_decode(tag_b64).filter(|t| t.len() == 16).ok_or("jwe-shape")?);
        let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &cek).map_err(|_| "jwe-key")?);
        let plain = key
            .open_in_place(aead::Nonce::assume_unique_for_key(iv), aead::Aad::from(header_b64.as_bytes()), &mut sealed)
            .map_err(|_| "jwe-tag")?;
        String::from_utf8(plain.to_vec()).map_err(|_| "jwe-shape")
    }

    fn verify(&self, jws: &str) -> Result<Vec<u8>, &'static str> {
        let parts: Vec<&str> = jws.trim().split('.').collect();
        let [header_b64, payload_b64, sig_b64] = parts[..] else {
            return Err("jws-shape");
        };
        let header: JoseHeader = parse_json(header_b64).ok_or("jws-header")?;
        if header.alg != "ES256" {
            return Err("jws-alg");
        }
        let sig = base64url_decode(sig_b64).ok_or("jws-shape")?;
        let signed = format!("{header_b64}.{payload_b64}");
        signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, &self.verification)
            .verify(signed.as_bytes(), &sig)
            .map_err(|_| "jws-signature")?;
        base64url_decode(payload_b64).ok_or("jws-shape")
    }
}

#[derive(Deserialize)]
struct JoseHeader {
    alg: String,
    enc: Option<String>,
}

fn parse_json<T: for<'de> Deserialize<'de>>(b64: &str) -> Option<T> {
    serde_json::from_slice(&base64url_decode(b64)?).ok()
}

/// RFC 3394 AES key unwrap with the default IV, for `A256KW`. Only a wrapped 256-bit key (40
/// bytes) is accepted: `A256GCM` takes nothing else, so any other length is not Google's.
pub fn aes_key_unwrap(kek: &[u8; 32], wrapped: &[u8]) -> Option<Vec<u8>> {
    if wrapped.len() != 40 {
        return None;
    }
    let cipher = aes::Aes256::new(GenericArray::from_slice(kek));
    let n = wrapped.len() / 8 - 1;
    let mut a: [u8; 8] = wrapped[..8].try_into().ok()?;
    let mut r: Vec<[u8; 8]> = wrapped[8..].chunks(8).map(|c| c.try_into().expect("8 bytes")).collect();
    for j in (0..6).rev() {
        for i in (1..=n).rev() {
            let t = (n * j + i) as u64;
            let mut block = [0u8; 16];
            block[..8].copy_from_slice(&(u64::from_be_bytes(a) ^ t).to_be_bytes());
            block[8..].copy_from_slice(&r[i - 1]);
            cipher.decrypt_block(GenericArray::from_mut_slice(&mut block));
            a.copy_from_slice(&block[..8]);
            r[i - 1].copy_from_slice(&block[8..]);
        }
    }
    (a == [0xa6; 8]).then(|| r.concat())
}

// ── The verdict ─────────────────────────────────────────────────────────────────────────────

/// The device level a verdict must reach: `strong`, `device` (the default) or `basic`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum DeviceLevel {
    Strong,
    #[default]
    Device,
    Basic,
}

impl DeviceLevel {
    fn accepts(self, verdicts: &[String]) -> bool {
        let has = |v: &str| verdicts.iter().any(|x| x == v);
        match self {
            DeviceLevel::Strong => has("MEETS_STRONG_INTEGRITY"),
            DeviceLevel::Device => has("MEETS_STRONG_INTEGRITY") || has("MEETS_DEVICE_INTEGRITY"),
            DeviceLevel::Basic => {
                has("MEETS_STRONG_INTEGRITY") || has("MEETS_DEVICE_INTEGRITY") || has("MEETS_BASIC_INTEGRITY")
            }
        }
    }
}

/// The thresholds, all tunable in `[access]` (`config.rs`).
#[derive(Debug, Clone)]
pub struct VerdictRules {
    pub package_name: String,
    pub device: DeviceLevel,
    /// `true`: only `PLAY_RECOGNIZED`, the binary Play distributed.
    pub play_recognized: bool,
    /// `true`: only `LICENSED`. Off by default: TApp is free.
    pub licensed: bool,
    /// Signing-certificate digests as Google reports them; empty is not checked.
    pub certificates: Vec<String>,
    /// How old Google's verdict may be, and how far in the future.
    pub max_age_secs: u64,
    pub clock_skew_secs: u64,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Payload {
    request_details: RequestDetails,
    app_integrity: AppIntegrity,
    device_integrity: DeviceIntegrity,
    account_details: AccountDetails,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct RequestDetails {
    request_package_name: String,
    nonce: String,
    timestamp_millis: serde_json::Value,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct AppIntegrity {
    app_recognition_verdict: String,
    package_name: String,
    certificate_sha256_digest: Vec<String>,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct DeviceIntegrity {
    device_recognition_verdict: Vec<String>,
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct AccountDetails {
    app_licensing_verdict: String,
}

/// What a verified payload says, once judged: the nonce it carries (for the caller to check
/// against the endpoint), or the one word an operator greps for.
pub fn judge(payload: &[u8], rules: &VerdictRules, now_ms: u64) -> Result<String, &'static str> {
    let p: Payload = serde_json::from_slice(payload).map_err(|_| "malformed")?;
    let r = &p.request_details;
    if r.request_package_name != rules.package_name {
        return Err("package");
    }
    let at = match &r.timestamp_millis {
        serde_json::Value::String(s) => s.parse::<u64>().ok(),
        serde_json::Value::Number(n) => n.as_u64(),
        _ => None,
    }
    .ok_or("malformed")?;
    if now_ms.saturating_sub(at) > rules.max_age_secs * 1000 {
        return Err("stale");
    }
    if at.saturating_sub(now_ms) > rules.clock_skew_secs * 1000 {
        return Err("future");
    }
    let app = &p.app_integrity;
    if rules.play_recognized && (app.app_recognition_verdict != "PLAY_RECOGNIZED" || app.package_name != rules.package_name) {
        return Err("app");
    }
    if !rules.certificates.is_empty() && !app.certificate_sha256_digest.iter().any(|d| rules.certificates.contains(d)) {
        return Err("certificate");
    }
    if !rules.device.accepts(&p.device_integrity.device_recognition_verdict) {
        return Err("device");
    }
    if rules.licensed && p.account_details.app_licensing_verdict != "LICENSED" {
        return Err("licensing");
    }
    if r.nonce.is_empty() {
        return Err("malformed");
    }
    Ok(r.nonce.clone())
}

#[cfg(test)]
pub mod testing {
    //! A stand-in for Google: seals a payload the way the Play Integrity Classic API does, with
    //! keys made here. Used by this module's tests and the relay's HTTP tests.
    use super::*;
    use aes::cipher::BlockEncrypt;
    use ring::rand::SystemRandom;
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};

    pub struct FakeGoogle {
        pub kek: [u8; 32],
        signer: EcdsaKeyPair,
    }

    impl FakeGoogle {
        pub fn new() -> Self {
            let rng = SystemRandom::new();
            let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng).expect("key");
            let signer = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &rng).expect("key");
            Self { kek: [0x5a; 32], signer }
        }

        /// The two strings the Play Console would download.
        pub fn console_keys(&self) -> (String, String) {
            let mut spki = P256_SPKI_PREFIX.to_vec();
            spki.extend_from_slice(self.signer.public_key().as_ref());
            (std_encode(&self.kek), std_encode(&spki))
        }

        pub fn token(&self, payload: &serde_json::Value) -> String {
            self.token_with(payload, "ES256", "A256KW")
        }

        pub fn token_with(&self, payload: &serde_json::Value, jws_alg: &str, jwe_alg: &str) -> String {
            let rng = SystemRandom::new();
            let header = base64url_encode(format!(r#"{{"alg":"{jws_alg}"}}"#).as_bytes());
            let body = base64url_encode(payload.to_string().as_bytes());
            let signed = format!("{header}.{body}");
            let sig = self.signer.sign(&rng, signed.as_bytes()).expect("signs");
            let jws = format!("{signed}.{}", base64url_encode(sig.as_ref()));

            let cek = [0x11u8; 32];
            let iv = [0x22u8; 12];
            let jwe_header = base64url_encode(format!(r#"{{"alg":"{jwe_alg}","enc":"A256GCM"}}"#).as_bytes());
            let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &cek).unwrap());
            let mut sealed = jws.into_bytes();
            let tag = key
                .seal_in_place_separate_tag(aead::Nonce::assume_unique_for_key(iv), aead::Aad::from(jwe_header.as_bytes()), &mut sealed)
                .unwrap();
            format!(
                "{jwe_header}.{}.{}.{}.{}",
                base64url_encode(&aes_key_wrap(&self.kek, &cek)),
                base64url_encode(&iv),
                base64url_encode(&sealed),
                base64url_encode(tag.as_ref())
            )
        }
    }

    /// Standard base64 with padding, as the Play Console writes its keys.
    pub fn std_encode(bytes: &[u8]) -> String {
        let mut out = base64url_encode(bytes).replace('-', "+").replace('_', "/");
        while out.len() % 4 != 0 {
            out.push('=');
        }
        out
    }

    pub fn aes_key_wrap(kek: &[u8; 32], key: &[u8]) -> Vec<u8> {
        let cipher = aes::Aes256::new(GenericArray::from_slice(kek));
        let n = key.len() / 8;
        let mut a = [0xa6u8; 8];
        let mut r: Vec<[u8; 8]> = key.chunks(8).map(|c| c.try_into().unwrap()).collect();
        for j in 0..6 {
            for i in 1..=n {
                let mut block = [0u8; 16];
                block[..8].copy_from_slice(&a);
                block[8..].copy_from_slice(&r[i - 1]);
                cipher.encrypt_block(GenericArray::from_mut_slice(&mut block));
                let t = (n * j + i) as u64;
                a = (u64::from_be_bytes(block[..8].try_into().unwrap()) ^ t).to_be_bytes();
                r[i - 1].copy_from_slice(&block[8..]);
            }
        }
        let mut out = a.to_vec();
        out.extend(r.concat());
        out
    }

    pub fn payload(nonce: &str, now_ms: u64) -> serde_json::Value {
        serde_json::json!({
            "requestDetails": { "requestPackageName": "com.example.app", "nonce": nonce, "timestampMillis": now_ms.to_string() },
            "appIntegrity": { "appRecognitionVerdict": "PLAY_RECOGNIZED", "packageName": "com.example.app", "certificateSha256Digest": ["cert-a"], "versionCode": "1" },
            "deviceIntegrity": { "deviceRecognitionVerdict": ["MEETS_DEVICE_INTEGRITY"] },
            "accountDetails": { "appLicensingVerdict": "UNEVALUATED" }
        })
    }

    pub fn rules() -> VerdictRules {
        VerdictRules {
            package_name: "com.example.app".into(),
            device: DeviceLevel::Device,
            play_recognized: true,
            licensed: false,
            certificates: vec![],
            max_age_secs: 300,
            clock_skew_secs: 60,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::*;
    use super::*;

    const NOW_MS: u64 = 1_790_000_000_000;

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
    }

    #[test]
    fn aes_key_unwrap_is_rfc_3394_section_4_6_and_takes_only_a_256_bit_key() {
        let kek: [u8; 32] = hex("000102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D1E1F").try_into().unwrap();
        let wrapped = hex("28C9F404C4B810F4CBCCB35CFB87F8263F5786E2D80ED326CBC7F0E71A99F43BFB988B9B7A02DD21");
        let key = hex("00112233445566778899AABBCCDDEEFF000102030405060708090A0B0C0D0E0F");
        assert_eq!(aes_key_unwrap(&kek, &wrapped), Some(key.clone()));
        assert_eq!(aes_key_wrap(&kek, &key), wrapped);
        let mut tampered = wrapped.clone();
        tampered[0] ^= 1;
        assert_eq!(aes_key_unwrap(&kek, &tampered), None);
        let short = aes_key_wrap(&kek, &key[..16]);
        assert_eq!(short.len(), 24);
        assert_eq!(aes_key_unwrap(&kek, &short), None, "a 128-bit key is not A256GCM's");
        assert_eq!(aes_key_unwrap(&kek, &[wrapped.clone(), vec![0; 8]].concat()), None);
    }

    #[test]
    fn base64_round_trips_and_has_one_spelling_per_value() {
        for len in 0..40 {
            let bytes: Vec<u8> = (0..len as u8).map(|b| b.wrapping_mul(37)).collect();
            assert_eq!(base64url_decode(&base64url_encode(&bytes)), Some(bytes.clone()));
            assert_eq!(base64_std_decode(&std_encode(&bytes)), Some(bytes));
        }
        assert_eq!(base64url_decode("aGk"), Some(b"hi".to_vec()));
        assert_eq!(base64_std_decode("aGk="), Some(b"hi".to_vec()));
        for bad in ["aGk=", "a", "a b", "a+b_", "ab/c", "aGl", "aGk==", "=aGk"] {
            assert_eq!(base64url_decode(bad), None, "url {bad:?}");
        }
        // "aGl" and "aGk" differ only in bits past the last byte: only the zero one is accepted.
        for bad in ["aGk", "aGk==", "aGl=", "a-b_", "aG=k", "aGk=aGk=", "a==="] {
            assert_eq!(base64_std_decode(bad), None, "std {bad:?}");
        }
    }

    #[test]
    fn a_token_google_sealed_opens_and_is_judged() {
        let google = FakeGoogle::new();
        let (dec, ver) = google.console_keys();
        let keys = IntegrityKeys::parse(&dec, &ver).expect("keys");
        let payload = keys.open(&google.token(&payload("the-nonce", NOW_MS))).expect("opens");
        assert_eq!(judge(&payload, &rules(), NOW_MS + 2_000), Ok("the-nonce".to_string()));
    }

    #[test]
    fn a_token_that_is_not_googles_does_not_open() {
        let google = FakeGoogle::new();
        let (dec, ver) = google.console_keys();
        let keys = IntegrityKeys::parse(&dec, &ver).expect("keys");
        let other = FakeGoogle::new();
        // Encrypted to our key but signed by somebody else.
        let (_, other_ver) = other.console_keys();
        let forged = IntegrityKeys::parse(&dec, &other_ver).unwrap();
        assert_eq!(forged.open(&google.token(&payload("n", NOW_MS))), Err("jws-signature"));
        // A different decryption key.
        let (_, _) = (dec.clone(), ver.clone());
        let wrong_kek = IntegrityKeys::parse(&std_encode(&[0x33; 32]), &ver).unwrap();
        assert_eq!(wrong_kek.open(&google.token(&payload("n", NOW_MS))), Err("jwe-key"));
        // Tampered ciphertext, the wrong algorithms, and junk.
        let token = google.token(&payload("n", NOW_MS));
        let mut parts: Vec<String> = token.split('.').map(String::from).collect();
        let mut ct = base64url_decode(&parts[3]).unwrap();
        ct[0] ^= 1;
        parts[3] = base64url_encode(&ct);
        assert_eq!(keys.open(&parts.join(".")), Err("jwe-tag"));
        assert_eq!(keys.open(&google.token_with(&payload("n", NOW_MS), "HS256", "A256KW")), Err("jws-alg"));
        assert_eq!(keys.open(&google.token_with(&payload("n", NOW_MS), "ES256", "dir")), Err("jwe-alg"));
        for junk in ["", "a.b.c", "a.b.c.d.e", "....."] {
            assert!(keys.open(junk).is_err(), "{junk:?}");
        }
    }

    #[test]
    fn the_keys_are_checked_at_start_up_and_never_printed() {
        let (dec, ver) = FakeGoogle::new().console_keys();
        assert!(IntegrityKeys::parse(&dec, &ver).is_ok());
        assert!(IntegrityKeys::parse("c2hvcnQ=", &ver).is_err(), "not 32 bytes");
        assert!(IntegrityKeys::parse(&base64url_encode(&[0x33; 32]), &ver).is_err(), "url-safe, unpadded: not the Console's");
        assert!(IntegrityKeys::parse(&dec, &dec).is_err(), "not a P-256 SPKI");
        assert!(IntegrityKeys::parse(&dec, "not base64!").is_err());
        assert_eq!(format!("{:?}", IntegrityKeys::parse(&dec, &ver).unwrap()), "IntegrityKeys(..)");
    }

    fn judged(edit: impl Fn(&mut serde_json::Value), rules: &VerdictRules) -> Result<String, &'static str> {
        let mut p = payload("n", NOW_MS);
        edit(&mut p);
        judge(p.to_string().as_bytes(), rules, NOW_MS)
    }

    #[test]
    fn the_verdict_is_held_to_every_threshold() {
        let r = rules();
        assert_eq!(judged(|_| {}, &r), Ok("n".into()));
        assert_eq!(judged(|p| p["requestDetails"]["requestPackageName"] = "org.other".into(), &r), Err("package"));
        assert_eq!(judged(|p| p["requestDetails"]["timestampMillis"] = (NOW_MS - 301_000).to_string().into(), &r), Err("stale"));
        assert_eq!(judged(|p| p["requestDetails"]["timestampMillis"] = (NOW_MS + 61_000).to_string().into(), &r), Err("future"));
        assert_eq!(judged(|p| p["requestDetails"]["timestampMillis"] = "soon".into(), &r), Err("malformed"));
        assert_eq!(judged(|p| p["appIntegrity"]["appRecognitionVerdict"] = "UNRECOGNIZED_VERSION".into(), &r), Err("app"));
        assert_eq!(judged(|p| p["deviceIntegrity"]["deviceRecognitionVerdict"] = serde_json::json!(["MEETS_VIRTUAL_INTEGRITY"]), &r), Err("device"));
        assert_eq!(judged(|p| p["deviceIntegrity"]["deviceRecognitionVerdict"] = serde_json::json!(["MEETS_BASIC_INTEGRITY"]), &r), Err("device"));
        assert_eq!(judged(|p| p["requestDetails"]["nonce"] = "".into(), &r), Err("malformed"));
        assert_eq!(judge(b"not json", &r, NOW_MS), Err("malformed"));
    }

    #[test]
    fn the_tunables_lower_or_raise_the_bar() {
        let basic = VerdictRules { device: DeviceLevel::Basic, ..rules() };
        let only_basic = |p: &mut serde_json::Value| {
            p["deviceIntegrity"]["deviceRecognitionVerdict"] = serde_json::json!(["MEETS_BASIC_INTEGRITY"])
        };
        assert_eq!(judged(only_basic, &basic), Ok("n".into()), "basic accepts basic alone");
        let virtual_only = |p: &mut serde_json::Value| {
            p["deviceIntegrity"]["deviceRecognitionVerdict"] = serde_json::json!(["MEETS_VIRTUAL_INTEGRITY"])
        };
        assert_eq!(judged(virtual_only, &basic), Err("device"), "an emulator passes no level");
        let strong = VerdictRules { device: DeviceLevel::Strong, ..rules() };
        assert_eq!(judged(|_| {}, &strong), Err("device"));
        let licensed = VerdictRules { licensed: true, ..rules() };
        assert_eq!(judged(|_| {}, &licensed), Err("licensing"));
        let pinned = VerdictRules { certificates: vec!["cert-b".into()], ..rules() };
        assert_eq!(judged(|_| {}, &pinned), Err("certificate"));
        let any_app = VerdictRules { play_recognized: false, ..rules() };
        assert_eq!(
            judged(|p| p["appIntegrity"]["appRecognitionVerdict"] = "UNRECOGNIZED_VERSION".into(), &any_app),
            Ok("n".into())
        );
    }
}
