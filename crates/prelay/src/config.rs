//! The relay's configuration file, and how it becomes a running server.
//!
//! The keys are the stock `iroh-relay` 1.2.0 ones, so `docs/peer/operations.md`'s `relay.toml`
//! works unchanged; what is new is the `[access]` table. Keys the stock binary has and the operator does
//! not use (metrics, the other access modes, `enable_relay = false`) are refused rather than
//! ignored, so a config copied from somewhere else fails at start instead of half-applying.
//!
//! **What an operator tunes, and where** (all in the TOML file unless noted):
//!
//! - `[access] keys_file`, or `TAPP_RELAY_ACCESS_KEYS` in the environment, which wins: the
//!   release keys, `kid=<64 hex>` each. Add a new release's key before that release ships;
//!   remove an old one only once the installs on it are few enough to lose their direct path.
//! - `[access] mode`: `"app-only"` (the default, and production) or `"everyone"` (a development
//!   relay on a LAN only; it logs a warning at start).
//! - `[access] accept`, or `TAPP_RELAY_ACCEPT`, which wins: **the relay-access flag** (ADR-15 §9
//!   step 3, amended 2026-09-27). `"derived-token"` (the default: release keys only, as before),
//!   `"play-integrity"` (relay passes only), or `"both"` (either, for the migration). Each kind it
//!   accepts needs its keys, and passes need the Play Integrity keys and a listener, or the relay
//!   does not start.
//! - **Play Integrity, checked here** (founder: "Relay checks it, no Google call"). Needed by
//!   `play-integrity` and `both`, refused at start-up when missing or malformed:
//!   - `pass_keys_file`, or `TAPP_RELAY_PASS_KEYS`: the relay's **secret** pass keys,
//!     `kid=<64 hex>` each (`openssl rand -hex 32`). The first line mints passes and nonces; every
//!     line verifies. Rotate by putting a new key first and keeping the old one for a day.
//!   - `integrity_decryption_key_file` and `integrity_verification_key_file`, or
//!     `TAPP_RELAY_INTEGRITY_DECRYPTION_KEY` / `TAPP_RELAY_INTEGRITY_VERIFICATION_KEY`: the two
//!     base64 keys the Play Console gives out under self-managed response encryption. The
//!     decryption key is a **secret**: mode 600, never in a backup, never logged.
//!   - `package_name`: the app's package as Google reports it.
//!   - `listen_addr`: the access routes' listener (`crate::http`), `[::]:8443` by default, and
//!     under `--dev` too (plain HTTP there): the app derives the port (`PEER_RELAY_ACCESS_PORT`).
//!     It serves TLS with `[tls]`'s certificate files, so `cert_mode` must be
//!     `Manual` or `Reloading` (certbot); `LetsEncrypt` keeps its certificate inside iroh-relay.
//!   - Verdict thresholds: `device_level` (`"device"`; `"basic"` if a stock pilot phone reports
//!     only basic integrity, founder-approved; `"strong"`), `app` (`"play-recognized"` or `"any"`),
//!     `licensing` (`"any"` or `"licensed"`), `certificates` (digests as Google reports them;
//!     empty is not checked), `verdict_max_age_secs` (300), `verdict_clock_skew_secs` (60).
//!   - Timings: `nonce_validity_secs` (600), `pass_lifetime_secs` (86400, a day),
//!     `pass_clock_skew_secs` (60), `pass_max_lifetime_secs` (604800, and at least the lifetime).
//!   - The access routes' rate: `challenges_per_endpoint_per_hour` (6),
//!     `challenges_per_client_per_hour` (120 across both routes, per IPv4 address or IPv6 /64,
//!     generous for carrier NAT), and `challenges_max_tracked` (100000 clients; past it the ones
//!     heard from longest ago are forgotten). The timings are bounded: a 0 or more than an hour
//!     (the skews, ten minutes) stops the start.
//! - `[limits]`: the bandwidth cap per client (`client.rx.bytes_per_second`, `max_burst_bytes`)
//!   and the new-connection rate (`accept_conn_limit`, `accept_conn_burst`). Try 64 KiB/s per
//!   client first: a session is rows and the odd photograph, not video.

use std::net::{Ipv6Addr, SocketAddr};
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use iroh_relay::defaults::{DEFAULT_HTTPS_PORT, DEFAULT_HTTP_PORT, DEFAULT_RELAY_QUIC_PORT};
use iroh_relay::server::{
    self as relay, reloading_resolver, AcmeConfig, ClientRateLimit, QuicConfig,
    DEFAULT_CERT_RELOAD_INTERVAL,
};
use rustls_pki_types::pem::PemObject;
use rustls_pki_types::{CertificateDer, PrivateKeyDer};
use serde::Deserialize;

use crate::access::{AppOnly, PassKeys, PassTiming, ReleaseKeys};
use crate::http::{AccessService, ChallengeLimits};
use crate::integrity::{DeviceLevel, IntegrityKeys, VerdictRules};

/// The environment variable that carries the release keys, and overrides `keys_file`.
pub const ENV_ACCESS_KEYS: &str = "TAPP_RELAY_ACCESS_KEYS";
/// The relay's **secret** pass keys (HMAC); overrides `pass_keys_file`.
pub const ENV_PASS_KEYS: &str = "TAPP_RELAY_PASS_KEYS";
/// The relay-access flag; overrides `[access] accept`.
pub const ENV_ACCEPT: &str = "TAPP_RELAY_ACCEPT";
/// The Play Console's two keys; each overrides its `*_file`.
pub const ENV_INTEGRITY_DECRYPTION_KEY: &str = "TAPP_RELAY_INTEGRITY_DECRYPTION_KEY";
pub const ENV_INTEGRITY_VERIFICATION_KEY: &str = "TAPP_RELAY_INTEGRITY_VERIFICATION_KEY";
/// The access routes' port, under `--dev` too: the app derives it (`PEER_RELAY_ACCESS_PORT`).
pub const ACCESS_PORT: u16 = 8443;
/// `--dev`'s port, the same as the stock binary's and `dev-relay.sh`'s.
pub const DEV_HTTP_PORT: u16 = 3340;

pub type Error = String;

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub http_bind_addr: Option<SocketAddr>,
    pub tls: Option<TlsConfig>,
    #[serde(default)]
    pub enable_quic_addr_discovery: bool,
    /// Accepted only as `true`, the stock default: a relay is all this program is.
    pub enable_relay: Option<bool>,
    /// Accepted only as `false`: the relay exports no metrics (nothing reads them).
    #[serde(default)]
    pub enable_metrics: bool,
    pub limits: Option<Limits>,
    pub key_cache_capacity: Option<usize>,
    #[serde(default)]
    pub access: AccessConfig,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AccessMode {
    #[default]
    AppOnly,
    Everyone,
}

/// Which tokens an app-only relay takes: the relay-access flag, one value per estate.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Accept {
    #[default]
    DerivedToken,
    PlayIntegrity,
    Both,
}

impl Accept {
    pub fn parse(text: &str) -> Result<Self, Error> {
        match text.trim() {
            "derived-token" => Ok(Accept::DerivedToken),
            "play-integrity" => Ok(Accept::PlayIntegrity),
            "both" => Ok(Accept::Both),
            other => Err(format!("{ENV_ACCEPT}={other:?}: it is derived-token, play-integrity or both")),
        }
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AccessConfig {
    #[serde(default)]
    pub mode: AccessMode,
    pub keys_file: Option<PathBuf>,
    #[serde(default)]
    pub accept: Accept,
    pub pass_keys_file: Option<PathBuf>,
    pub pass_clock_skew_secs: Option<u64>,
    pub pass_max_lifetime_secs: Option<u64>,
    pub listen_addr: Option<SocketAddr>,
    pub integrity_decryption_key_file: Option<PathBuf>,
    pub integrity_verification_key_file: Option<PathBuf>,
    pub package_name: Option<String>,
    #[serde(default)]
    pub device_level: DeviceLevel,
    #[serde(default)]
    pub app: AppRule,
    #[serde(default)]
    pub licensing: LicensingRule,
    #[serde(default)]
    pub certificates: Vec<String>,
    pub verdict_max_age_secs: Option<u64>,
    pub verdict_clock_skew_secs: Option<u64>,
    pub nonce_validity_secs: Option<u64>,
    pub pass_lifetime_secs: Option<u64>,
    pub challenges_per_endpoint_per_hour: Option<usize>,
    pub challenges_per_client_per_hour: Option<usize>,
    pub challenges_max_tracked: Option<usize>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AppRule {
    #[default]
    PlayRecognized,
    Any,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LicensingRule {
    #[default]
    Any,
    Licensed,
}

/// What the environment says about access. Each value, when set, wins over the TOML file.
#[derive(Debug, Default, Clone)]
pub struct AccessEnv {
    pub keys: Option<String>,
    pub pass_keys: Option<String>,
    pub accept: Option<String>,
    pub integrity_decryption_key: Option<String>,
    pub integrity_verification_key: Option<String>,
}

impl AccessEnv {
    pub fn from_process() -> Self {
        Self {
            keys: std::env::var(ENV_ACCESS_KEYS).ok(),
            pass_keys: std::env::var(ENV_PASS_KEYS).ok(),
            accept: std::env::var(ENV_ACCEPT).ok(),
            integrity_decryption_key: std::env::var(ENV_INTEGRITY_DECRYPTION_KEY).ok(),
            integrity_verification_key: std::env::var(ENV_INTEGRITY_VERIFICATION_KEY).ok(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum CertMode {
    Manual,
    LetsEncrypt,
    Reloading,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TlsConfig {
    pub https_bind_addr: Option<SocketAddr>,
    pub quic_bind_addr: Option<SocketAddr>,
    #[serde(default, deserialize_with = "string_or_seq")]
    pub hostname: Vec<String>,
    pub cert_mode: CertMode,
    pub cert_dir: Option<PathBuf>,
    pub manual_cert_path: Option<PathBuf>,
    pub manual_key_path: Option<PathBuf>,
    #[serde(default = "yes")]
    pub prod_tls: bool,
    pub contact: Option<String>,
}

fn yes() -> bool {
    true
}

fn string_or_seq<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum OneOrMany {
        One(String),
        Many(Vec<String>),
    }
    Ok(match OneOrMany::deserialize(d)? {
        OneOrMany::One(one) => vec![one],
        OneOrMany::Many(many) => many,
    })
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Limits {
    /// Connections held before a new one is refused as `full` (`crate::room`). Absent, never full.
    pub full_at: Option<usize>,
    pub accept_conn_limit: Option<f64>,
    pub accept_conn_burst: Option<usize>,
    pub client: Option<ClientLimits>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClientLimits {
    pub rx: Option<RateLimit>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RateLimit {
    pub bytes_per_second: Option<u32>,
    pub max_burst_bytes: Option<u32>,
}

impl Config {
    pub fn parse(text: &str) -> Result<Self, Error> {
        let config: Config = toml::from_str(text).map_err(|e| format!("the config is not valid: {e}"))?;
        if config.enable_relay == Some(false) {
            return Err("enable_relay must be true: this program is only a relay".into());
        }
        if config.enable_metrics {
            return Err("enable_metrics must be false: this relay exports no metrics".into());
        }
        Ok(config)
    }

    fn http_bind_addr(&self, dev: bool) -> SocketAddr {
        self.http_bind_addr.unwrap_or_else(|| {
            (Ipv6Addr::UNSPECIFIED, if dev { DEV_HTTP_PORT } else { DEFAULT_HTTP_PORT }).into()
        })
    }
}

impl TlsConfig {
    fn cert_dir(&self) -> PathBuf {
        self.cert_dir.clone().unwrap_or_else(|| PathBuf::from("."))
    }
    fn cert_path(&self) -> PathBuf {
        self.manual_cert_path.clone().unwrap_or_else(|| self.cert_dir().join("default.crt"))
    }
    fn key_path(&self) -> PathBuf {
        self.manual_key_path.clone().unwrap_or_else(|| self.cert_dir().join("default.key"))
    }
}

/// The release keys: the environment wins over the file, and neither may be empty.
pub fn load_keys(access: &AccessConfig, env: Option<String>) -> Result<ReleaseKeys, Error> {
    if let Some(text) = env.filter(|t| !t.trim().is_empty()) {
        return ReleaseKeys::parse(&text).map_err(|e| format!("{ENV_ACCESS_KEYS}: {e}"));
    }
    let path = access
        .keys_file
        .as_ref()
        .ok_or_else(|| format!("app-only access needs [access] keys_file or {ENV_ACCESS_KEYS}"))?;
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("could not read the keys file {}: {e}", path.display()))?;
    ReleaseKeys::parse(&text).map_err(|e| format!("{}: {e}", path.display()))
}

/// The relay's **secret** pass keys (HMAC): the environment wins over the file, and neither may be empty.
pub fn load_pass_keys(access: &AccessConfig, env: Option<String>) -> Result<PassKeys, Error> {
    if let Some(text) = env.filter(|t| !t.trim().is_empty()) {
        return PassKeys::parse(&text).map_err(|e| format!("{ENV_PASS_KEYS}: {e}"));
    }
    let path = access.pass_keys_file.as_ref().ok_or_else(|| {
        format!("accepting relay passes needs [access] pass_keys_file or {ENV_PASS_KEYS}")
    })?;
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("could not read the pass keys file {}: {e}", path.display()))?;
    PassKeys::parse(&text).map_err(|e| format!("{}: {e}", path.display()))
}

/// The flag the relay runs under: the environment wins over `[access] accept`.
pub fn accept(access: &AccessConfig, env: &AccessEnv) -> Result<Accept, Error> {
    match env.accept.as_deref().filter(|t| !t.trim().is_empty()) {
        Some(text) => Accept::parse(text),
        None => Ok(access.accept),
    }
}

/// One value from the environment or, failing that, from a file; `what` names it in errors.
fn secret(env: Option<String>, file: &Option<PathBuf>, env_name: &str, key: &str) -> Result<String, Error> {
    if let Some(text) = env.filter(|t| !t.trim().is_empty()) {
        return Ok(text);
    }
    let path = file.as_ref().ok_or_else(|| format!("Play Integrity needs [access] {key} or {env_name}"))?;
    std::fs::read_to_string(path).map_err(|e| format!("could not read {}: {e}", path.display()))
}

/// The access routes, built and checked: every key parsed, every threshold set.
pub fn access_service(access: &AccessConfig, env: &AccessEnv, passes: PassKeys) -> Result<AccessService, Error> {
    let decryption = secret(
        env.integrity_decryption_key.clone(),
        &access.integrity_decryption_key_file,
        ENV_INTEGRITY_DECRYPTION_KEY,
        "integrity_decryption_key_file",
    )?;
    let verification = secret(
        env.integrity_verification_key.clone(),
        &access.integrity_verification_key_file,
        ENV_INTEGRITY_VERIFICATION_KEY,
        "integrity_verification_key_file",
    )?;
    let integrity = IntegrityKeys::parse(&decryption, &verification)?;
    let package_name = access
        .package_name
        .clone()
        .filter(|p| !p.trim().is_empty())
        .ok_or("Play Integrity needs [access] package_name")?;
    let pass_lifetime_secs = access.pass_lifetime_secs.unwrap_or(24 * 60 * 60);
    let max = access.pass_max_lifetime_secs.unwrap_or(PassTiming::default().max_lifetime_secs);
    if pass_lifetime_secs == 0 || pass_lifetime_secs > max {
        return Err(format!("pass_lifetime_secs must be between 1 and pass_max_lifetime_secs ({max})"));
    }
    let defaults = ChallengeLimits::default();
    let limits = ChallengeLimits {
        per_endpoint_per_hour: access.challenges_per_endpoint_per_hour.unwrap_or(defaults.per_endpoint_per_hour),
        per_client_per_hour: access.challenges_per_client_per_hour.unwrap_or(defaults.per_client_per_hour),
        max_tracked: access.challenges_max_tracked.unwrap_or(defaults.max_tracked),
    };
    if limits.per_endpoint_per_hour == 0 || limits.per_client_per_hour == 0 || limits.max_tracked < 2 {
        return Err("the challenge limits must be at least 1 (and challenges_max_tracked at least 2)".into());
    }
    // A zero or an absurd timing is a typo, and each would open or shut the gate silently.
    let bounded = |name: &str, value: Option<u64>, default: u64, max: u64| -> Result<u64, Error> {
        let value = value.unwrap_or(default);
        if value == 0 || value > max {
            return Err(format!("{name} must be between 1 and {max}, not {value}"));
        }
        Ok(value)
    };
    let nonce_validity_secs = bounded("nonce_validity_secs", access.nonce_validity_secs, 600, 3_600)?;
    let max_age_secs = bounded("verdict_max_age_secs", access.verdict_max_age_secs, 300, 3_600)?;
    let verdict_skew_secs = bounded("verdict_clock_skew_secs", access.verdict_clock_skew_secs, 60, 600)?;
    let clock_skew_secs =
        bounded("pass_clock_skew_secs", access.pass_clock_skew_secs, PassTiming::default().clock_skew_secs, 600)?;
    Ok(AccessService {
        passes,
        integrity,
        rules: VerdictRules {
            package_name,
            device: access.device_level,
            play_recognized: access.app == AppRule::PlayRecognized,
            licensed: access.licensing == LicensingRule::Licensed,
            certificates: access.certificates.clone(),
            max_age_secs,
            clock_skew_secs: verdict_skew_secs,
        },
        nonce_validity_secs,
        clock_skew_secs,
        pass_lifetime_secs,
        limits,
        limiter: Default::default(),
    })
}

/// What the config builds: the relay's access check, and the access routes when passes are on.
pub struct Built {
    pub control: Arc<dyn relay::DynAccessControl>,
    pub service: Option<AccessService>,
}

/// The access control the config asks for.
pub fn access_control(access: &AccessConfig, env: AccessEnv) -> Result<Built, Error> {
    match access.mode {
        AccessMode::Everyone => {
            tracing::warn!("access mode is \"everyone\": any endpoint may use this relay. Development only.");
            Ok(Built { control: Arc::new(relay::AllowAll), service: None })
        }
        AccessMode::AppOnly => {
            let accept = accept(access, &env)?;
            let derived = match accept {
                Accept::DerivedToken | Accept::Both => Some(load_keys(access, env.keys.clone())?),
                Accept::PlayIntegrity => None,
            };
            let passes = match accept {
                Accept::PlayIntegrity | Accept::Both => Some(load_pass_keys(access, env.pass_keys.clone())?),
                Accept::DerivedToken => None,
            };
            let service = match &passes {
                Some(passes) => Some(access_service(access, &env, passes.clone())?),
                None => None,
            };
            let defaults = PassTiming::default();
            let timing = PassTiming {
                clock_skew_secs: access.pass_clock_skew_secs.unwrap_or(defaults.clock_skew_secs),
                max_lifetime_secs: access.pass_max_lifetime_secs.unwrap_or(defaults.max_lifetime_secs),
            };
            tracing::info!(
                ?accept,
                kids = ?derived.as_ref().map_or(vec![], |k| k.kids().collect::<Vec<_>>()),
                pass_kids = ?passes.as_ref().map_or(vec![], |k| k.kids().collect::<Vec<_>>()),
                device_level = ?service.as_ref().map(|s| s.rules.device),
                "app-only access"
            );
            Ok(Built { control: Arc::new(AppOnly::with(derived, passes, timing)), service })
        }
    }
}

/// The access routes' TLS: `[tls]`'s own certificate files, for `Manual` and `Reloading`.
pub async fn access_tls(config: &Config) -> Result<tokio_rustls::TlsAcceptor, Error> {
    let tls = config.tls.as_ref().ok_or("the access routes need [tls]")?;
    let builder = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("tls: {e}"))?
        .with_no_client_auth();
    let mut server_config = match tls.cert_mode {
        CertMode::Manual => builder
            .with_single_cert(load_certs(&tls.cert_path())?, load_key(&tls.key_path())?)
            .map_err(|e| format!("tls: {e}"))?,
        CertMode::Reloading => {
            let resolver = reloading_resolver(
                builder.crypto_provider(),
                tls.cert_path(),
                tls.key_path(),
                DEFAULT_CERT_RELOAD_INTERVAL,
            )
            .await
            .map_err(|e| format!("tls: {e}"))?;
            builder.with_cert_resolver(resolver)
        }
        CertMode::LetsEncrypt => {
            return Err("Play Integrity's access routes need cert_mode \"Manual\" or \"Reloading\": \
                        LetsEncrypt keeps its certificate inside iroh-relay"
                .into())
        }
    };
    server_config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(tokio_rustls::TlsAcceptor::from(Arc::new(server_config)))
}

/// Where the access routes listen.
pub fn access_addr(config: &Config) -> SocketAddr {
    config.access.listen_addr.unwrap_or_else(|| (Ipv6Addr::UNSPECIFIED, ACCESS_PORT).into())
}

fn load_certs(path: &Path) -> Result<Vec<CertificateDer<'static>>, Error> {
    CertificateDer::pem_file_iter(path)
        .map_err(|e| format!("could not open {}: {e}", path.display()))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("could not read certificates from {}: {e}", path.display()))
}

fn load_key(path: &Path) -> Result<PrivateKeyDer<'static>, Error> {
    PrivateKeyDer::from_pem_file(path).map_err(|e| format!("could not read the key {}: {e}", path.display()))
}

async fn cert_config(tls: &TlsConfig) -> Result<relay::CertConfig, Error> {
    let builder = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("tls: {e}"))?
        .with_no_client_auth();
    Ok(match tls.cert_mode {
        CertMode::Manual => {
            let certs = load_certs(&tls.cert_path())?;
            let key = load_key(&tls.key_path())?;
            let server_config = builder.with_single_cert(certs, key).map_err(|e| format!("tls: {e}"))?;
            relay::CertConfig::Manual { server_config }
        }
        CertMode::Reloading => {
            let resolver = reloading_resolver(
                builder.crypto_provider(),
                tls.cert_path(),
                tls.key_path(),
                DEFAULT_CERT_RELOAD_INTERVAL,
            )
            .await
            .map_err(|e| format!("tls: {e}"))?;
            relay::CertConfig::Manual { server_config: builder.with_cert_resolver(resolver) }
        }
        CertMode::LetsEncrypt => {
            if tls.hostname.is_empty() {
                return Err("LetsEncrypt needs [tls] hostname".into());
            }
            let contact = tls.contact.clone().ok_or("LetsEncrypt needs [tls] contact")?;
            let acme_config = AcmeConfig::letsencrypt(tls.prod_tls)
                .domains(tls.hostname.clone())
                .contact(vec![format!("mailto:{contact}")])
                .cache_path(tls.cert_dir());
            relay::CertConfig::LetsEncrypt { acme_config, server_config_builder: builder }
        }
    })
}

fn limits(config: &Option<Limits>) -> Result<relay::Limits, Error> {
    let mut out = relay::Limits::default();
    let Some(limits) = config else { return Ok(out) };
    out.accept_conn_limit = limits.accept_conn_limit;
    out.accept_conn_burst = limits.accept_conn_burst;
    if let Some(rx) = limits.client.as_ref().and_then(|c| c.rx.as_ref()) {
        match rx.bytes_per_second {
            Some(bps) => {
                let bps = NonZeroU32::new(bps).ok_or("bytes_per_second must not be 0")?;
                let mut limit = ClientRateLimit::new(bps);
                limit.max_burst_bytes = match rx.max_burst_bytes {
                    Some(burst) => Some(NonZeroU32::new(burst).ok_or("max_burst_bytes must not be 0")?),
                    None => None,
                };
                out.client_rx = Some(limit);
            }
            None if rx.max_burst_bytes.is_some() => {
                return Err("max_burst_bytes needs bytes_per_second".into());
            }
            None => {}
        }
    }
    Ok(out)
}

/// The server the config describes. `dev` serves plain HTTP on 3340, as the stock `--dev` does,
/// and ignores `[tls]`; the access check is **not** relaxed by it.
pub async fn server_config(
    config: &Config,
    dev: bool,
    access: Arc<dyn relay::DynAccessControl>,
) -> Result<relay::ServerConfig, Error> {
    let http = config.http_bind_addr(dev);
    let (tls, quic) = match (&config.tls, dev) {
        (Some(tls), false) => {
            let https = tls.https_bind_addr.unwrap_or_else(|| SocketAddr::new(http.ip(), DEFAULT_HTTPS_PORT));
            let quic = config.enable_quic_addr_discovery.then(|| {
                QuicConfig::new(tls.quic_bind_addr.unwrap_or_else(|| SocketAddr::new(https.ip(), DEFAULT_RELAY_QUIC_PORT)))
            });
            (Some(relay::TlsConfig::new(https, cert_config(tls).await?)), quic)
        }
        _ if config.enable_quic_addr_discovery && !dev => {
            return Err("QUIC address discovery needs [tls]".into());
        }
        _ => (None, None),
    };

    let mut relay_config = relay::RelayConfig::new(http);
    relay_config.tls = tls;
    relay_config.limits = limits(&config.limits)?;
    relay_config.key_cache_capacity = config.key_cache_capacity;
    relay_config.access = match config.limits.as_ref().and_then(|limits| limits.full_at) {
        None => access,
        Some(0) => return Err("[limits] full_at of 0 would refuse everyone".into()),
        Some(full_at) => Arc::new(crate::room::Room::new(access, full_at)),
    };

    let mut server = relay::ServerConfig::default();
    server.relay = Some(relay_config);
    server.quic = quic;
    Ok(server)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_relay_that_is_always_full_does_not_start() {
        let start = |text: &str| {
            let config = Config::parse(text).expect("parses");
            async move { server_config(&config, true, Arc::new(relay::AllowAll)).await.map(|_| ()) }
        };
        assert_eq!(start("[limits]\nfull_at = 9").await, Ok(()));
        assert!(start("[limits]\nfull_at = 0").await.unwrap_err().contains("refuse everyone"));
    }

    #[test]
    fn the_operations_doc_config_parses() {
        let config = Config::parse(
            r#"
            http_bind_addr = "[::]:80"
            enable_relay = true
            enable_quic_addr_discovery = true
            enable_metrics = false

            [tls]
            cert_mode = "LetsEncrypt"
            hostname = "relay.invalid"
            contact = "ops@relay.invalid"
            https_bind_addr = "[::]:443"

            [limits.client.rx]
            bytes_per_second = 65536
            max_burst_bytes = 262144

            [access]
            keys_file = "/etc/prelay/relay-access.keys"
            "#,
        )
        .expect("parses");
        assert_eq!(config.access.mode, AccessMode::AppOnly, "app-only is the default");
        assert_eq!(config.tls.as_ref().map(|t| t.cert_mode), Some(CertMode::LetsEncrypt));
        let built = limits(&config.limits).expect("limits");
        assert!(built.client_rx.is_some());
    }

    #[test]
    fn a_key_it_does_not_know_stops_the_start() {
        assert!(Config::parse("access.shared_token = [\"a\"]").is_err());
        assert!(Config::parse("enable_metrics = true").is_err());
        assert!(Config::parse("enable_relay = false").is_err());
        assert!(Config::parse("[access]\nmode = \"allowlist\"").is_err());
    }

    fn env(keys: Option<String>, pass_keys: Option<String>, accept: Option<&str>) -> AccessEnv {
        let (dec, ver) = crate::integrity::testing::FakeGoogle::new().console_keys();
        AccessEnv {
            keys,
            pass_keys,
            accept: accept.map(str::to_string),
            integrity_decryption_key: Some(dec),
            integrity_verification_key: Some(ver),
        }
    }

    fn with_package() -> AccessConfig {
        AccessConfig { package_name: Some("com.example.app".into()), ..AccessConfig::default() }
    }

    #[test]
    fn app_only_without_keys_does_not_start() {
        let access = AccessConfig::default();
        assert!(access_control(&access, env(None, None, None)).is_err());
        assert!(access_control(&access, env(Some("   ".into()), None, None)).is_err());
        let keys = format!("r1={}", "00".repeat(32));
        assert!(access_control(&access, env(Some(keys), None, None)).is_ok());
    }

    #[test]
    fn the_environment_wins_over_the_file() {
        let access = AccessConfig { keys_file: Some("/nonexistent/keys".into()), ..AccessConfig::default() };
        assert!(load_keys(&access, None).is_err(), "a missing file is an error, not an open relay");
        let keys = load_keys(&access, Some(format!("r9={}", "22".repeat(32)))).expect("from the env");
        assert_eq!(keys.kids().collect::<Vec<_>>(), ["r9"]);
    }

    #[test]
    fn the_flag_defaults_to_the_derived_token_and_each_mode_needs_its_own_keys() {
        let parsed = Config::parse("[access]\nkeys_file = \"/etc/prelay/relay-access.keys\"").expect("parses");
        assert_eq!(parsed.access.accept, Accept::DerivedToken, "derived-token is the default");

        let keys = Some(format!("r1={}", "00".repeat(32)));
        let pass_keys = Some(format!("k1={}", "03".repeat(32)));
        let access = with_package();

        // derived-token: release keys only; pass keys alone do not start it.
        assert!(access_control(&access, env(keys.clone(), None, Some("derived-token"))).is_ok());
        assert!(access_control(&access, env(None, pass_keys.clone(), Some("derived-token"))).is_err());
        // play-integrity: pass keys only; it does not start on release keys, and needs none.
        assert!(access_control(&access, env(None, pass_keys.clone(), Some("play-integrity"))).is_ok());
        assert!(access_control(&access, env(keys.clone(), None, Some("play-integrity"))).is_err());
        // both: both, or it does not start.
        assert!(access_control(&access, env(keys.clone(), pass_keys.clone(), Some("both"))).is_ok());
        assert!(access_control(&access, env(keys.clone(), None, Some("both"))).is_err());
        assert!(access_control(&access, env(None, pass_keys.clone(), Some("both"))).is_err());
        // A value the flag does not have stops the start rather than falling back.
        assert!(access_control(&access, env(keys, pass_keys, Some("integrity"))).is_err());
    }

    #[test]
    fn the_flag_and_the_pass_timings_come_from_the_file_and_the_environment_wins() {
        let parsed = Config::parse(
            "[access]\naccept = \"both\"\npass_keys_file = \"/nonexistent\"\npass_clock_skew_secs = 30\npass_max_lifetime_secs = 86400",
        )
        .expect("parses");
        assert_eq!(parsed.access.accept, Accept::Both);
        assert_eq!(parsed.access.pass_max_lifetime_secs, Some(86_400));
        assert_eq!(accept(&parsed.access, &env(None, None, Some("play-integrity"))), Ok(Accept::PlayIntegrity));
        assert_eq!(accept(&parsed.access, &env(None, None, Some(" "))), Ok(Accept::Both));
        assert!(load_pass_keys(&parsed.access, None).is_err(), "a missing file is an error");
        assert!(Config::parse("[access]\naccept = \"everything\"").is_err());
    }

    #[test]
    fn play_integrity_does_not_start_without_its_keys_and_package() {
        let pass_keys = Some(format!("k1={}", "03".repeat(32)));
        let pi = |access: &AccessConfig, env: AccessEnv| access_control(access, env).map(|b| b.service.is_some());
        assert_eq!(pi(&with_package(), env(None, pass_keys.clone(), Some("play-integrity"))), Ok(true));
        assert_eq!(pi(&with_package(), env(Some(format!("r1={}", "00".repeat(32))), None, None)), Ok(false));
        assert!(pi(&AccessConfig::default(), env(None, pass_keys.clone(), Some("play-integrity"))).is_err(), "package");
        let mut no_dec = env(None, pass_keys.clone(), Some("play-integrity"));
        no_dec.integrity_decryption_key = None;
        assert!(pi(&with_package(), no_dec).is_err(), "decryption key");
        let mut bad_dec = env(None, pass_keys.clone(), Some("play-integrity"));
        bad_dec.integrity_decryption_key = Some("c2hvcnQ".into());
        assert!(pi(&with_package(), bad_dec).is_err(), "a decryption key that is not 32 bytes");
        let mut bad_ver = env(None, pass_keys.clone(), Some("play-integrity"));
        bad_ver.integrity_verification_key = Some("c2hvcnQ".into());
        assert!(pi(&with_package(), bad_ver).is_err(), "a verification key that is not P-256");
        let too_long = AccessConfig { pass_lifetime_secs: Some(8 * 86_400), ..with_package() };
        assert!(pi(&too_long, env(None, pass_keys.clone(), Some("play-integrity"))).is_err());
        let zero = AccessConfig { challenges_per_client_per_hour: Some(0), ..with_package() };
        assert!(pi(&zero, env(None, pass_keys, Some("play-integrity"))).is_err());
    }

    #[test]
    fn the_verdict_tunables_parse_with_device_the_default_and_basic_allowed() {
        let parsed = Config::parse(
            "[access]\npackage_name = \"p\"\ndevice_level = \"basic\"\napp = \"any\"\nlicensing = \"licensed\"\ncertificates = [\"c\"]\nnonce_validity_secs = 300\nchallenges_per_endpoint_per_hour = 3",
        )
        .expect("parses");
        assert_eq!(parsed.access.device_level, DeviceLevel::Basic);
        assert_eq!(parsed.access.app, AppRule::Any);
        assert_eq!(parsed.access.licensing, LicensingRule::Licensed);
        assert_eq!(Config::parse("").unwrap().access.device_level, DeviceLevel::Device);
        assert!(Config::parse("[access]\ndevice_level = \"virtual\"").is_err());
        let service = access_service(
            &parsed.access,
            &env(None, None, None),
            crate::access::PassKeys::parse(&format!("k1={}", "03".repeat(32))).unwrap(),
        )
        .expect("builds");
        assert_eq!(service.rules.device, DeviceLevel::Basic);
        assert!(!service.rules.play_recognized && service.rules.licensed);
        assert_eq!(service.nonce_validity_secs, 300);
        assert_eq!(service.limits.per_endpoint_per_hour, 3);
        assert_eq!(service.pass_lifetime_secs, 86_400);
    }

    #[tokio::test]
    async fn the_access_routes_refuse_a_lets_encrypt_relay() {
        let parsed = Config::parse(
            "[tls]\ncert_mode = \"LetsEncrypt\"\nhostname = \"relay.invalid\"\ncontact = \"a@relay.invalid\"",
        )
        .unwrap();
        assert!(access_tls(&parsed).await.is_err());
        assert!(access_tls(&Config::default()).await.is_err());
        assert_eq!(access_addr(&Config::default()).port(), ACCESS_PORT);
    }

    #[test]
    fn a_zero_or_absurd_timing_stops_the_start() {
        let passes = || crate::access::PassKeys::parse(&format!("k1={}", "03".repeat(32))).unwrap();
        let base = AccessConfig { package_name: Some("p".into()), ..AccessConfig::default() };
        assert!(access_service(&base, &env(None, None, None), passes()).is_ok());
        for bad in [
            AccessConfig { nonce_validity_secs: Some(0), ..AccessConfig { package_name: Some("p".into()), ..Default::default() } },
            AccessConfig { nonce_validity_secs: Some(86_400), package_name: Some("p".into()), ..Default::default() },
            AccessConfig { verdict_max_age_secs: Some(0), package_name: Some("p".into()), ..Default::default() },
            AccessConfig { verdict_clock_skew_secs: Some(0), package_name: Some("p".into()), ..Default::default() },
            AccessConfig { verdict_clock_skew_secs: Some(3_600), package_name: Some("p".into()), ..Default::default() },
            AccessConfig { pass_clock_skew_secs: Some(0), package_name: Some("p".into()), ..Default::default() },
            AccessConfig { challenges_max_tracked: Some(1), package_name: Some("p".into()), ..Default::default() },
        ] {
            assert!(access_service(&bad, &env(None, None, None), passes()).is_err(), "{bad:?}");
        }
        let skewed = AccessConfig { pass_clock_skew_secs: Some(120), package_name: Some("p".into()), ..Default::default() };
        assert_eq!(access_service(&skewed, &env(None, None, None), passes()).unwrap().clock_skew_secs, 120);
    }
}
