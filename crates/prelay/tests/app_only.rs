//! The gate end to end: a real relay server with the app-only check, and real relay clients
//! presenting a token, a wrong token, another endpoint's token, and nothing.
//!
//! The phone half (the crate that derives the URL and sends the header) is tested in
//! `packages/peer-iroh/rust/src/tests.rs`; the derivation both halves share is the vector in
//! `src/access.rs` and `packages/peer/src/relay-access.test.ts`.

use std::net::Ipv4Addr;
use std::sync::Arc;

use iroh_base::SecretKey;
use iroh_relay::client::ClientBuilder;
use iroh_relay::server::{RelayConfig, Server, ServerConfig};
use iroh_base::RelayUrl;
use prelay::access::{AppOnly, PassKeys, PassTiming, ReleaseKeys};

const KEYS: &str = "r1=000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

fn tls() -> rustls::ClientConfig {
    rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .expect("ring supports the defaults")
        .with_root_certificates(rustls::RootCertStore::empty())
        .with_no_client_auth()
}

async fn gated_relay() -> (Server, RelayUrl) {
    relay_with(AppOnly::new(ReleaseKeys::parse(KEYS).expect("keys"))).await
}

async fn relay_with(access: AppOnly) -> (Server, RelayUrl) {
    let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
    relay.access = Arc::new(access);
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    let server = Server::spawn(config).await.expect("the relay starts");
    let url: RelayUrl = format!("http://{}", server.http_addr().expect("http")).parse().expect("url");
    (server, url)
}

async fn connects(url: &RelayUrl, secret: SecretKey, token: Option<String>) -> bool {
    let mut builder = ClientBuilder::new(url.clone(), secret, iroh_dns::dns::DnsResolver::new()).tls_client_config(tls());
    if let Some(token) = token {
        builder = builder.auth_token(token);
    }
    builder.connect().await.is_ok()
}

#[tokio::test]
async fn only_an_endpoint_presenting_its_own_token_is_admitted() {
    let (_server, url) = gated_relay().await;
    let keys = ReleaseKeys::parse(KEYS).expect("keys");

    let phone = SecretKey::from_bytes(&[1u8; 32]);
    let phone_id = phone.public().to_string();
    let token = keys.mint("r1", &phone_id).expect("mints");
    assert!(connects(&url, phone.clone(), Some(token.clone())).await, "the app's own token admits it");

    let stranger = SecretKey::from_bytes(&[2u8; 32]);
    assert!(!connects(&url, stranger.clone(), None).await, "no token, no relay");
    assert!(!connects(&url, stranger.clone(), Some("v1.r1.nonsense".into())).await, "a malformed token");
    assert!(
        !connects(&url, stranger, Some(token)).await,
        "a token lifted from another phone is bound to that phone's endpoint id"
    );

    let retired = ReleaseKeys::parse(&format!("r0={}", "33".repeat(32))).expect("keys");
    let old_release = SecretKey::from_bytes(&[3u8; 32]);
    let old_token = retired.mint("r0", &old_release.public().to_string()).expect("mints");
    assert!(!connects(&url, old_release, Some(old_token)).await, "a retired release key is refused");
}

const PASS_KEYS: &str = "k1=0909090909090909090909090909090909090909090909090909090909090909";

fn passes() -> PassKeys {
    PassKeys::parse(PASS_KEYS).expect("pass keys")
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).expect("after 1970").as_secs()
}

#[tokio::test]
async fn under_play_integrity_only_a_live_pass_for_this_endpoint_is_admitted() {
    let (_server, url) = relay_with(AppOnly::with(None, Some(passes()), PassTiming::default())).await;

    let phone = SecretKey::from_bytes(&[4u8; 32]);
    let phone_id = phone.public().to_string();
    let pass = passes().mint(&phone_id, now() + 3_600);
    assert!(connects(&url, phone.clone(), Some(pass.clone())).await, "a live pass for this endpoint");

    let expired = passes().mint(&phone_id, now() - 3_600);
    assert!(!connects(&url, phone.clone(), Some(expired)).await, "an expired pass");

    let stranger = SecretKey::from_bytes(&[5u8; 32]);
    assert!(!connects(&url, stranger, Some(pass)).await, "a pass is bound to its endpoint id");

    let derived = ReleaseKeys::parse(KEYS).expect("keys").mint("r1", &phone_id).expect("mints");
    assert!(!connects(&url, phone.clone(), Some(derived)).await, "play-integrity takes no derived token");

    let forger = PassKeys::parse(&format!("k1={}", "06".repeat(32))).expect("keys");
    let forged = forger.mint(&phone_id, now() + 3_600);
    assert!(!connects(&url, phone, Some(forged)).await, "a pass minted under any other key");
}

#[tokio::test]
async fn under_both_either_kind_is_admitted() {
    let access = AppOnly::with(Some(ReleaseKeys::parse(KEYS).expect("keys")), Some(passes()), PassTiming::default());
    let (_server, url) = relay_with(access).await;

    let phone = SecretKey::from_bytes(&[7u8; 32]);
    let phone_id = phone.public().to_string();
    let derived = ReleaseKeys::parse(KEYS).expect("keys").mint("r1", &phone_id).expect("mints");
    assert!(connects(&url, phone.clone(), Some(derived)).await, "the derived token, during the migration");
    let pass = passes().mint(&phone_id, now() + 3_600);
    assert!(connects(&url, phone.clone(), Some(pass)).await, "a pass");
    assert!(!connects(&url, phone, None).await, "still nothing for nothing");
}
